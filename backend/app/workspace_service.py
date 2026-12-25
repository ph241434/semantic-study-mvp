"""Transactional workspace history, recoverable deletion, and workspace search."""

from contextvars import ContextVar
from datetime import date, datetime
from functools import wraps
import re

from fastapi import HTTPException
from fastapi.routing import APIRoute
from sqlalchemy import Date, DateTime, select
from sqlalchemy.exc import OperationalError

from . import models


current_request = ContextVar("workspace_request", default=None)
ROW_MODELS = {
    model.__tablename__: model
    for model in (models.KnowledgeEntry, models.Flowchart, models.FlowNode, models.FlowEdge, models.Concept, models.Note, models.Relationship, models.Promotion)
}
# Not part of undo history: whether something has been opened yet changes without being an edit.
UNTRACKED_COLUMNS = {"is_new"}
# Models that go to Trash. Relationships are history-tracked but not trashable: undo deletes and recreates them.
CONTENT_MODELS = tuple(model for model in ROW_MODELS.values() if hasattr(model, "trash_batch_id"))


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
                key: value.isoformat() if isinstance(value, (datetime, date)) else value
                for key, value in row.items() if key not in UNTRACKED_COLUMNS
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
    changed_concepts = {int(item_id) for item_id in before.get("concepts", {})}
    changed_relationships = bool(before.get("relationships"))
    if changed_concepts:
        diagrams.update(row[0] for row in db.execute(
            select(models.FlowNode.__table__.c.flowchart_id).where(
                models.FlowNode.__table__.c.concept_id.in_(changed_concepts),
                models.FlowNode.__table__.c.deleted_at.is_(None),
            )
        ))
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
        "entries": bool(before.get("knowledge_entries") or changed_concepts),
        "concepts": bool(changed_concepts) or changed_relationships,
        "flowcharts": bool(before.get("flowcharts") or before.get("flow_nodes") or before.get("flow_edges")),
        "diagram_ids": sorted(diagrams),
        "notes": bool(before.get("notes")),
        "trash": any(
            (old or {}).get("deleted_at") != (after.get(table, {}).get(item_id) or {}).get("deleted_at")
            for table, rows in before.items() for item_id, old in rows.items()
        ),
    }


def mutation_label(request) -> str:
    override = getattr(request.state, "workspace_label", None)
    if override:
        return override
    path = request.url.path
    if path.endswith('/detail'):
        return 'Create detailed flowchart'
    if path.startswith("/notes"):
        if path.endswith("/move"):
            return "Move note"
        return f"{'Move to Trash:' if request.method == 'DELETE' else 'Create' if request.method == 'POST' else 'Edit'} note"
    if path.endswith("/move"):
        if path.startswith("/workspace/concepts/"):
            return "Move concept file"
        return "Move folder" if path.startswith("/knowledge") else "Move flowchart"
    if path.endswith("/reorganize"):
        return "Reorganize diagram"
    if path.endswith("/restore"):
        return "Restore from Trash"
    if path.startswith("/workspace/concepts/") and request.method == "PATCH":
        return "Rename concept"
    noun = "concept" if path.startswith("/workspace/concepts/") else "folder" if path.startswith("/knowledge") else "step" if "flow-nodes" in path or path.endswith("/nodes") else "connection" if "edge" in path else "flowchart"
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
    return db.query(model).execution_options(include_deleted=True, all_vaults=True).filter(model.id == item_id).first()


def rename_concept(db, concept_id: int, name: str):
    concept = db.query(models.Concept).filter_by(id=concept_id).first()
    if concept is None:
        raise HTTPException(404, "Concept not found")
    if concept.name == name:
        return concept
    if db.query(models.Concept).filter(models.Concept.name == name, models.Concept.id != concept_id).first() is not None:
        raise HTTPException(409, "A concept with that name already exists")
    concept.name = name
    # A concept has one shared name, including file entries awaiting restoration.
    for entry in db.query(models.KnowledgeEntry).execution_options(include_deleted=True).filter_by(concept_id=concept_id, entry_type="concept"):
        entry.name = name
    db.flush()
    return concept


def move_concept_file(db, concept_id: int, folder_id: int | None, entry_id: int | None):
    concept = db.query(models.Concept).filter_by(id=concept_id).first()
    if concept is None:
        raise HTTPException(404, "Concept not found")
    if folder_id is not None:
        folder = db.query(models.KnowledgeEntry).filter_by(id=folder_id, entry_type="folder").first()
        if folder is None:
            raise HTTPException(400, "Destination must be an available folder")
    files = db.query(models.KnowledgeEntry).filter_by(concept_id=concept_id, entry_type="concept")
    if entry_id is not None:
        entry = files.filter_by(id=entry_id).first()
        if entry is None:
            raise HTTPException(404, "Concept file not found")
    else:
        existing = files.order_by(models.KnowledgeEntry.id).all()
        if len(existing) > 1:
            raise HTTPException(409, "Choose which concept file to move")
        entry = existing[0] if existing else None
    if entry is not None and entry.parent_id == folder_id:
        return entry
    siblings = db.query(models.KnowledgeEntry).filter_by(parent_id=folder_id).all()
    order = max((item.sort_order for item in siblings), default=-1) + 1
    if entry is None:
        entry = models.KnowledgeEntry(name=concept.name, concept_id=concept_id, entry_type="concept", parent_id=folder_id, sort_order=order)
        db.add(entry)
    else:
        entry.parent_id, entry.sort_order = folder_id, order
    db.flush()
    return entry


def trash(db, kind: str, item_id: int):
    model = {"folder": models.KnowledgeEntry, "flowchart": models.Flowchart, "node": models.FlowNode, "edge": models.FlowEdge, "concept": models.Concept, "note": models.Note}[kind]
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
    if kind in ("note", "concept"):
        # The flowcharts written in it go with it, and come back with it.
        written = db.query(models.Flowchart).filter((models.Flowchart.note_id if kind == "note" else models.Flowchart.concept_id) == item_id).all()
        records.extend(written)
        chart_ids = {chart.id for chart in written}
    if kind == "folder":
        entries = db.query(models.KnowledgeEntry).execution_options(include_deleted=True).filter(models.KnowledgeEntry.deleted_at.is_(None)).all()
        ids = {item_id}
        while True:
            children = {entry.id for entry in entries if entry.parent_id in ids}
            if children <= ids:
                break
            ids.update(children)
        records = [entry for entry in entries if entry.id in ids]
        charts = db.query(models.Flowchart).filter(models.Flowchart.folder_id.in_(ids)).all()
        for chart in charts:
            if chart.concept_id is not None or chart.note_id is not None:
                chart.folder_id = None  # written on a page that isn't going to Trash: it stays with its text
        charts = [chart for chart in charts if chart.concept_id is None and chart.note_id is None]
        records.extend(charts)
        records.extend(db.query(models.Note).filter(models.Note.folder_id.in_(ids)).all())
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
    for note in db.query(models.Note):
        if note.folder_id is not None and (note.folder_id not in entries or entries[note.folder_id].entry_type != "folder"):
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


def require_free_name(db, concept_id: int, name: str):
    """A concept can come back only while no other one has taken its name."""
    if db.query(models.Concept).filter(models.Concept.name == name, models.Concept.id != concept_id).first() is not None:
        raise HTTPException(409, f"Another concept is called “{name}” now. Rename it first, then bring this one back.")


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
        if isinstance(row, models.Concept):
            require_free_name(db, row.id, row.name)
    for row in rows:
        row.deleted_at, row.trash_batch_id = None, None
    db.flush()
    notice = None
    for row in rows:
        field = "parent_id" if isinstance(row, models.KnowledgeEntry) else "folder_id" if isinstance(row, (models.Flowchart, models.Note)) else None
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
                if not hasattr(model, "deleted_at"):
                    db.delete(record)
                    continue
                kind = "concept_file" if table == "knowledge_entries" and record.entry_type == "concept" else {"knowledge_entries": "folder", "flowcharts": "flowchart", "flow_nodes": "node", "flow_edges": "edge", "concepts": "concept", "notes": "note"}[table]
                batch = models.WorkspaceTrash(kind=kind, item_id=record.id, name=getattr(record, "name", getattr(record, "label", None)) or "Connection")
                db.add(batch)
                db.flush()
                record.deleted_at, record.trash_batch_id = models.utc_now(), batch.id
                continue
            if table == "concepts" and values.get("deleted_at") is None:
                require_free_name(db, int(item_id), values["name"])
            if record is None:
                record = model(id=int(item_id))
                db.add(record)
            for column in model.__table__.columns:
                if column.name in values and column.name != "id":
                    value = values[column.name]
                    if value is not None and isinstance(column.type, DateTime):
                        value = datetime.fromisoformat(value)
                    elif value is not None and isinstance(column.type, Date):
                        value = date.fromisoformat(value)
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
    from .note_service import blocks_plain_text, plain_text

    for concept in db.query(models.Concept):
        locations = sorted((path(entry.parent_id) for entry in entries.values() if entry.concept_id == concept.id), key=lambda location: (len(location), str(location)))
        page_text = "\n".join((concept.description, blocks_plain_text(db, concept.blocks)))
        add("concept", concept.id, concept.name, locations[0] if locations else [], page_text, concept_id=concept.id)
    for note in db.query(models.Note):
        add("note", note.id, note.name, path(note.folder_id), plain_text(db, note), note_id=note.id,
            journal=note.folder_id is None, journal_date=note.journal_date.isoformat() if note.journal_date else None)
    for node in db.query(models.FlowNode):
        chart = charts.get(node.flowchart_id)
        if chart:
            add("node", node.id, node.label, path(chart.folder_id) + [{"id": chart.id, "name": chart.name}], flowchart_id=chart.id, node_id=node.id)
    results.sort(key=lambda item: (item["rank"], item["title"].casefold(), item["kind"], item["id"]))
    return results[:limit]
