"""Transactional workspace history, recoverable deletion, and workspace search."""

from contextvars import ContextVar
from datetime import datetime
from functools import wraps
import re

from fastapi import HTTPException
from fastapi.routing import APIRoute
from sqlalchemy import DateTime, select
from sqlalchemy.exc import OperationalError

from . import models


current_request = ContextVar("workspace_request", default=None)
ROW_MODELS = {
    model.__tablename__: model
    for model in (models.KnowledgeEntry, models.Flowchart, models.FlowNode, models.FlowEdge)
}
CONTENT_MODELS = tuple(ROW_MODELS.values())


def lock_workspace(db):
    connection = db.connection()
    if connection.dialect.name == "sqlite" and not connection.connection.driver_connection.in_transaction:
        try:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
        except OperationalError as error:
            if "locked" in str(error).lower():
                raise HTTPException(409, "Another workspace edit is still saving. Try again.") from error
            raise


def session_id() -> str | None:
    request = current_request.get()
    value = request.headers.get("X-Workspace-Session") if request else None
    if value and not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", value):
        raise HTTPException(400, "Invalid workspace session")
    return value


def snapshot(db) -> dict:
    # Read table rows directly: history must include records hidden by the active-only ORM filter.
    return {
        name: {
            str(row["id"]): {
                key: value.isoformat() if isinstance(value, datetime) else value for key, value in row.items()
            }
            for row in db.execute(select(model.__table__)).mappings()
        }
        for name, model in ROW_MODELS.items()
    }


def difference(before: dict, after: dict) -> tuple[dict, dict]:
    previous, following = {}, {}
    for table in ROW_MODELS:
        for item_id in before[table].keys() | after[table].keys():
            old, new = before[table].get(item_id), after[table].get(item_id)
            if old != new:
                previous.setdefault(table, {})[item_id] = old
                following.setdefault(table, {})[item_id] = new
    return previous, following


def affected(db, before: dict, after: dict) -> dict:
    diagrams = set()
    for table in ("flow_nodes", "flow_edges"):
        for row in list(before.get(table, {}).values()) + list(after.get(table, {}).values()):
            if row:
                diagrams.add(row["flowchart_id"])
    changed_charts = set()
    for item_id, old in before.get("flowcharts", {}).items():
        new = after.get("flowcharts", {}).get(item_id)
        if old is None or new is None or old.get("deleted_at") != new.get("deleted_at"):
            changed_charts.add(int(item_id))
    if changed_charts:
        diagrams.update(changed_charts)
        diagrams.update(
            row[0] for row in db.execute(
                select(models.FlowNode.__table__.c.flowchart_id).where(
                    models.FlowNode.__table__.c.child_flowchart_id.in_(changed_charts),
                    models.FlowNode.__table__.c.deleted_at.is_(None),
                )
            )
        )
    return {
        "entries": bool(before.get("knowledge_entries")),
        "flowcharts": bool(before.get("flowcharts") or before.get("flow_nodes") or before.get("flow_edges")),
        "diagram_ids": sorted(diagrams),
        "trash": any(
            (old or {}).get("deleted_at") != (after.get(table, {}).get(item_id) or {}).get("deleted_at")
            for table, rows in before.items() for item_id, old in rows.items()
        ),
    }


def mutation_label(request) -> str:
    path = request.url.path
    if path.endswith('/detail'):
        return 'Create detailed flowchart'
    if path.endswith("/move"):
        return "Move folder" if path.startswith("/knowledge") else "Move flowchart"
    if path.endswith("/reorganize"):
        return "Reorganize diagram"
    if path.endswith("/restore"):
        return "Restore from Trash"
    noun = "folder" if path.startswith("/knowledge") else "step" if "flow-nodes" in path or path.endswith("/nodes") else "connection" if "edge" in path else "flowchart"
    return f"{'Move to Trash:' if request.method == 'DELETE' else 'Create' if request.method == 'POST' else 'Edit'} {noun}"


def perform_mutation(db, function):
    request = current_request.get()
    owner = session_id()
    lock_workspace(db)
    before = snapshot(db)
    commit = db.commit
    # Service methods retain their existing API, but the outer action owns the single commit.
    db.commit = db.flush
    try:
        result = function()
        db.flush()
        after = snapshot(db)
        previous, following = difference(before, after)
        if previous:
            validate_active(db)
        if previous and owner:
            db.query(models.WorkspaceAction).filter_by(session_id=owner, state="undone").update({"state": "discarded"})
            latest = db.query(models.WorkspaceAction).filter_by(session_id=owner, state="applied").order_by(models.WorkspaceAction.id.desc()).first()
            group = request.headers.get("X-Workspace-Group") if request else None
            if latest and group == str(latest.id):
                combined_before = {table: dict(rows) for table, rows in latest.before_rows.items()}
                combined_after = {table: dict(rows) for table, rows in latest.after_rows.items()}
                for table, rows in previous.items():
                    for item_id, row in rows.items():
                        combined_before.setdefault(table, {}).setdefault(item_id, row)
                for table, rows in following.items():
                    combined_after.setdefault(table, {}).update(rows)
                latest.before_rows, latest.after_rows, latest.expected_rows = combined_before, combined_after, combined_after
                action = latest
            else:
                action = models.WorkspaceAction(
                    session_id=owner, label=mutation_label(request), before_rows=previous,
                    after_rows=following, expected_rows=following, state="applied",
                )
                db.add(action)
            db.flush()
            old_ids = [row.id for row in db.query(models.WorkspaceAction).filter(
                models.WorkspaceAction.session_id == owner, models.WorkspaceAction.state.in_(("applied", "undone"))
            ).order_by(models.WorkspaceAction.id.desc()).offset(100)]
            if old_ids:
                db.query(models.WorkspaceAction).filter(models.WorkspaceAction.id.in_(old_ids)).update({"state": "discarded"}, synchronize_session=False)
            if request:
                request.state.workspace_action = (action.id, action.label, affected(db, previous, following))
        commit()
        return result
    except Exception:
        db.rollback()
        raise
    finally:
        db.commit = commit


class WorkspaceRoute(APIRoute):
    def __init__(self, *args, **kwargs):
        endpoint = kwargs.get("endpoint")
        path = kwargs.get("path", args[0] if args else "")
        methods = set(kwargs.get("methods") or {"GET"})
        if endpoint and methods & {"POST", "PATCH", "DELETE"} and not path.endswith(("/undo", "/redo")) and not getattr(endpoint, "workspace_wrapped", False):
            @wraps(endpoint)
            def wrapped(*values, **parameters):
                return perform_mutation(parameters["db"], lambda: endpoint(*values, **parameters))

            wrapped.workspace_wrapped = True
            kwargs["endpoint"] = wrapped
        super().__init__(*args, **kwargs)


def raw_item(db, model, item_id):
    return db.query(model).execution_options(include_deleted=True).filter(model.id == item_id).first()


def trash(db, kind: str, item_id: int):
    model = {"folder": models.KnowledgeEntry, "flowchart": models.Flowchart, "node": models.FlowNode, "edge": models.FlowEdge}[kind]
    item = db.query(model).filter(model.id == item_id).first()
    if item is None:
        raise HTTPException(404, "Item not found")
    if kind == "folder" and item.entry_type != "folder":
        raise HTTPException(400, "Only folders can be moved to Trash here")
    batch = models.WorkspaceTrash(kind=kind, item_id=item_id, name=getattr(item, "name", getattr(item, "label", None)) or "Connection")
    db.add(batch)
    db.flush()
    records = [item]
    chart_ids = {item_id} if kind == "flowchart" else set()
    if kind == "folder":
        entries = db.query(models.KnowledgeEntry).all()
        ids = {item_id}
        while True:
            children = {entry.id for entry in entries if entry.parent_id in ids}
            if children <= ids:
                break
            ids.update(children)
        records = [entry for entry in entries if entry.id in ids]
        charts = db.query(models.Flowchart).filter(models.Flowchart.folder_id.in_(ids)).all()
        records.extend(charts)
        chart_ids = {chart.id for chart in charts}
    if chart_ids:
        records.extend(db.query(models.FlowNode).filter(models.FlowNode.flowchart_id.in_(chart_ids)).all())
        records.extend(db.query(models.FlowEdge).filter(models.FlowEdge.flowchart_id.in_(chart_ids)).all())
    elif kind == "node":
        records.extend(db.query(models.FlowEdge).filter(
            (models.FlowEdge.source_node_id == item_id) | (models.FlowEdge.target_node_id == item_id)
        ).all())
    now = models.utc_now()
    for record in records:
        record.deleted_at, record.trash_batch_id = now, batch.id
    db.commit()
    return batch


def trash_list(db):
    result = []
    for batch in db.query(models.WorkspaceTrash).order_by(models.WorkspaceTrash.id.desc()):
        counts = {}
        for model in CONTENT_MODELS:
            count = db.query(model).execution_options(include_deleted=True).filter(
                model.trash_batch_id == batch.id, model.deleted_at.is_not(None)
            ).count()
            if count:
                counts[model.__tablename__] = count
        if counts:
            result.append({"id": batch.id, "kind": batch.kind, "name": batch.name, "deleted_at": batch.deleted_at, "counts": counts})
    return result


def validate_active(db):
    entries = {row.id: row for row in db.query(models.KnowledgeEntry)}
    charts = {row.id: row for row in db.query(models.Flowchart)}
    nodes = {row.id: row for row in db.query(models.FlowNode)}
    for entry in entries.values():
        current, seen = entry, set()
        while current.parent_id is not None:
            if current.id in seen:
                raise HTTPException(409, "This operation would create a folder cycle")
            seen.add(current.id)
            parent = entries.get(current.parent_id)
            if parent is None or parent.entry_type != "folder":
                raise HTTPException(409, "Restore the parent folder first")
            current = parent
    for chart in charts.values():
        if chart.folder_id is not None and (chart.folder_id not in entries or entries[chart.folder_id].entry_type != "folder"):
            raise HTTPException(409, "Restore the parent folder first")
    for node in nodes.values():
        if node.flowchart_id not in charts:
            raise HTTPException(409, "Restore the containing flowchart first")
    for edge in db.query(models.FlowEdge):
        source, target = nodes.get(edge.source_node_id), nodes.get(edge.target_node_id)
        if source is None or target is None:
            raise HTTPException(409, "Restore the connection's endpoint steps first")
        if source.flowchart_id != edge.flowchart_id or target.flowchart_id != edge.flowchart_id:
            raise HTTPException(409, "Connection endpoints must belong to their diagram")
    # Detail links to trashed diagrams stay intact; active detail chains must remain acyclic.
    children = {}
    for node in nodes.values():
        if node.child_flowchart_id in charts:
            children.setdefault(node.flowchart_id, set()).add(node.child_flowchart_id)
    def visit(item_id, visiting, visited):
        if item_id in visiting:
            raise HTTPException(409, "This operation would create a detailed-flowchart cycle")
        if item_id in visited:
            return
        visiting.add(item_id)
        for child in children.get(item_id, ()):
            visit(child, visiting, visited)
        visiting.remove(item_id)
        visited.add(item_id)
    visited = set()
    for item_id in charts:
        visit(item_id, set(), visited)


def restore(db, batch_id: int):
    batch = db.get(models.WorkspaceTrash, batch_id)
    if not batch:
        raise HTTPException(404, "Trash item not found")
    rows = [row for model in CONTENT_MODELS for row in db.query(model).execution_options(include_deleted=True).filter(
        model.trash_batch_id == batch_id, model.deleted_at.is_not(None)
    )]
    if not rows:
        raise HTTPException(409, "This item has already been restored")
    for row in rows:
        row.deleted_at, row.trash_batch_id = None, None
    db.flush()
    notice = None
    for row in rows:
        field = "parent_id" if isinstance(row, models.KnowledgeEntry) else "folder_id" if isinstance(row, models.Flowchart) else None
        if field and getattr(row, field) is not None:
            parent = db.query(models.KnowledgeEntry).filter_by(id=getattr(row, field)).first()
            if parent is None:
                setattr(row, field, None)
                notice = "The original folder is unavailable. Restored to the top level."
    db.flush()
    validate_active(db)
    db.commit()
    return {"notice": notice}


def replay(db, action_id: int, redo: bool):
    lock_workspace(db)
    owner = session_id()
    action = db.query(models.WorkspaceAction).filter_by(id=action_id, session_id=owner).first() if owner else None
    if action is None:
        raise HTTPException(404, "Undo action not found in this browser session")
    expected_state = "undone" if redo else "applied"
    query = db.query(models.WorkspaceAction).filter_by(session_id=owner, state=expected_state)
    next_action = query.order_by(models.WorkspaceAction.id.asc() if redo else models.WorkspaceAction.id.desc()).first()
    if action.state != expected_state or next_action.id != action.id:
        raise HTTPException(409, "Undo history has changed. Use the latest available action.")
    before = snapshot(db)
    for table, rows in action.expected_rows.items():
        for item_id, expected in rows.items():
            if before[table].get(item_id) != expected:
                raise HTTPException(409, "This item was changed elsewhere. Undo cannot overwrite the newer changes.")
    target = action.after_rows if redo else action.before_rows
    for table, rows in target.items():
        model = ROW_MODELS[table]
        for item_id, values in rows.items():
            record = raw_item(db, model, int(item_id))
            if values is None:
                if record is None:
                    continue
                batch = models.WorkspaceTrash(kind={"knowledge_entries": "folder", "flowcharts": "flowchart", "flow_nodes": "node", "flow_edges": "edge"}[table], item_id=record.id, name=getattr(record, "name", getattr(record, "label", None)) or "Connection")
                db.add(batch)
                db.flush()
                record.deleted_at, record.trash_batch_id = models.utc_now(), batch.id
                continue
            if record is None:
                record = model(id=int(item_id))
                db.add(record)
            for column in model.__table__.columns:
                if column.name in values and column.name != "id":
                    value = values[column.name]
                    if value is not None and isinstance(column.type, DateTime):
                        value = datetime.fromisoformat(value)
                    setattr(record, column.name, value)
    db.flush()
    db.expire_all()
    validate_active(db)
    after = snapshot(db)
    previous, following = difference(before, after)
    action.state = "applied" if redo else "undone"
    action.expected_rows = {
        table: {item_id: after[table].get(item_id) for item_id in rows}
        for table, rows in action.after_rows.items()
    }
    db.commit()
    return {"action_id": action.id, "label": action.label, "changes": affected(db, previous, following)}


def search(db, query: str, limit: int = 50):
    term = query.strip().casefold()
    if not term:
        return []
    entries = {entry.id: entry for entry in db.query(models.KnowledgeEntry)}
    charts = {chart.id: chart for chart in db.query(models.Flowchart)}
    def path(folder_id):
        result, seen = [], set()
        while folder_id in entries and folder_id not in seen:
            seen.add(folder_id)
            entry = entries[folder_id]
            result.insert(0, {"id": entry.id, "name": entry.name})
            folder_id = entry.parent_id
        return result
    results = []
    def add(kind, item_id, title, location, description="", **extra):
        if term not in title.casefold() and term not in description.casefold():
            return
        rank = 0 if title.casefold() == term else 1 if title.casefold().startswith(term) else 2
        results.append({"kind": kind, "id": item_id, "title": title, "path": location, "rank": rank, **extra})
    for entry in entries.values():
        if entry.entry_type == "folder":
            add("folder", entry.id, entry.name, path(entry.parent_id))
    for chart in charts.values():
        add("flowchart", chart.id, chart.name, path(chart.folder_id), chart.description, flowchart_id=chart.id)
    for concept in db.query(models.Concept):
        locations = sorted((path(entry.parent_id) for entry in entries.values() if entry.concept_id == concept.id), key=lambda location: (len(location), str(location)))
        add("concept", concept.id, concept.name, locations[0] if locations else [], concept.description, concept_id=concept.id)
    for node in db.query(models.FlowNode):
        chart = charts.get(node.flowchart_id)
        if chart:
            add("node", node.id, node.label, path(chart.folder_id) + [{"id": chart.id, "name": chart.name}], flowchart_id=chart.id, node_id=node.id)
    results.sort(key=lambda item: (item["rank"], item["title"].casefold(), item["kind"], item["id"]))
    return results[:limit]
