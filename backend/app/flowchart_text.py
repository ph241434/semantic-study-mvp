"""Flowcharts written on a concept page.

A line "/flowchart Name" (stored as "flowchart:: Name") starts one. The lines indented under it are its steps, top
to bottom, each pointing to the next:

    /flowchart Dijkstra's algorithm
        Set every distance to infinity, the source to 0
        Pop the closest vertex from the [[Priority Queue]]
        Relax each edge out of it
        Any vertex left?
            yes: Pop the closest vertex from the Priority Queue
            no: Done

- A step ending in "?" is a decision. Lines under a step like "yes: <step>" (or "→ <step>") are its arrows instead of
  the arrow to the next step: they point at the step with that text, or at a new step when none has it. The words
  yes, no, success, failure and retry give the arrow that kind; "PASS (success): <step>" gives a label and a kind,
  "(retry): <step>" a kind without a label.
- "/stop" under a step: no arrow out of it.
- Other lines under a step are a more detailed flowchart opened from that step, written the same way.
- A step can start with its kind: /start, /end, /process, /decision, /io, /data, /external, /sub. Otherwise the first
  step is the start, a step nothing leaves is an end, and "?" or two or more arrows make a decision.
- "Step — explanation" gives the step an explanation; [[Concept]] links the step to a concept, and "Step · [[Concept]]"
  links it without putting the name in the step.

The text is the only source: saving the page rebuilds the flowchart, keeping each step (and its recall history and
position) by the line it was written on.
"""

import re
from dataclasses import dataclass, field

from sqlalchemy.orm import Session

from . import models

FLOWCHART_LINE = re.compile(r"^\s*flowchart::\s*(.*?)\s*$", re.I)
STEP_TYPE = re.compile(r"^/(start|end|process|decision|io|data|external|sub)(?:\s+|$)(.*)$", re.I | re.S)
ARROW = re.compile(r"^(?:→|->)\s*(.+)$")
BRANCH = re.compile(r"^([^:\[\]/→]{1,40}):\s+(.+)$")
STOP = re.compile(r"^/stop\s*$", re.I)
ATTACHED = re.compile(r"\s+·\s+\[\[c:(\d+)\]\]\s*$")
CONCEPT_LINK = re.compile(r"\[\[c:(\d+)\]\]")
TYPE_FOR_WORD = {"start": "start", "end": "end", "process": "process", "decision": "decision", "io": "input_output",
                 "data": "data", "external": "external_system", "sub": "subprocess"}
WORD_FOR_TYPE = {value: key for key, value in TYPE_FOR_WORD.items()}
EDGE_WORDS = {"yes", "no", "success", "failure", "retry"}
LABEL_KIND = re.compile(r"^(.*?)\s*\((normal|yes|no|success|failure|retry)\)$", re.I)


def arrow_parts(label: str | None) -> tuple[str | None, str]:
    """(label, edge type) for what's before the colon of an arrow line: "yes", "PASS (success)", "(retry)"."""
    if not label:
        return None, "normal"
    typed = LABEL_KIND.match(label)
    if typed:
        return typed.group(1).strip() or None, typed.group(2).lower()
    return label, label.lower() if label.lower() in EDGE_WORDS else "normal"


def arrow_prefix(label: str | None, edge_type: str) -> str | None:
    """How an arrow's label and kind are written before the colon (None: a plain "→" arrow)."""
    if label and (edge_type == ("normal" if label.lower() not in EDGE_WORDS else label.lower())):
        return label
    if label:
        return f"{label} ({edge_type})"
    return f"({edge_type})" if edge_type != "normal" else None


def flowchart_name(text: str) -> str | None:
    """The name on a "flowchart:: Name" line, or None for any other line."""
    match = FLOWCHART_LINE.match(text or "")
    return match.group(1) if match else None


@dataclass
class Branch:
    block_id: str
    label: str | None
    edge_type: str
    target: str


@dataclass
class Step:
    block_id: str
    text: str
    kind: str | None = None
    branches: list[Branch] = field(default_factory=list)
    stop: bool = False
    detail: list["Step"] = field(default_factory=list)


def _groups(blocks: list[dict], depth: int) -> list[tuple[dict, list[dict]]]:
    """The lines at depth, each with the lines under it."""
    groups: list[tuple[dict, list[dict]]] = []
    for block in blocks:
        level = block.get("depth", 0)
        if level == depth:
            groups.append((block, []))
        elif level > depth and groups:
            groups[-1][1].append(block)
    return groups


def parse_steps(blocks: list[dict], depth: int) -> list[Step]:
    """The steps written at depth (with what's under each), as parsed from a flowchart's lines."""
    steps = []
    for block, under in _groups(blocks, depth):
        text = (block.get("text") or "").strip()
        if not text:
            continue
        kind = None
        typed = STEP_TYPE.match(text)
        if typed:
            kind, text = TYPE_FOR_WORD[typed.group(1).lower()], typed.group(2).strip()
        step = Step(block_id=block["id"], text=text, kind=kind)
        detail_lines: list[dict] = []
        for child, child_under in _groups(under, depth + 1):
            line = (child.get("text") or "").strip()
            if not line:
                continue
            if STOP.match(line):
                step.stop = True
                continue
            if not STEP_TYPE.match(line):
                arrow, branch = ARROW.match(line), BRANCH.match(line)
                if arrow or branch:
                    label, edge_type = arrow_parts(branch.group(1).strip() if branch and not arrow else None)
                    target = (arrow.group(1) if arrow else branch.group(2)).strip()
                    step.branches.append(Branch(child["id"], label, edge_type, target))
                    continue
            detail_lines += [child, *child_under]
        step.detail = parse_steps(detail_lines, depth + 1)
        steps.append(step)
    return steps


def parse_page(blocks: list[dict]) -> list[tuple[str, str, list[Step]]]:
    """Every flowchart on a page: (its line's block id, its name, its steps)."""
    found = []
    for index, block in enumerate(blocks):
        name = flowchart_name(block.get("text", ""))
        if name is None:
            continue
        depth = block.get("depth", 0)
        under = []
        for later in blocks[index + 1:]:
            if later.get("depth", 0) <= depth:
                break
            under.append(later)
        found.append((block["id"], name, parse_steps(under, depth + 1)))
    return found


def infer_kind(label: str, index: int, arrows_written: int, arrows_out: int) -> str:
    if label.rstrip().endswith("?") or arrows_written >= 2:
        return "decision"
    if index == 0:
        return "start"
    if arrows_out == 0:
        return "end"
    return "process"


# --- building the flowchart from the text --------------------------------------------------------------------------


def _names(db: Session, ids: set[int]) -> dict[int, str]:
    return {row.id: row.name for row in db.query(models.Concept).filter(models.Concept.id.in_(ids))} if ids else {}


def step_fields(db: Session, text: str) -> tuple[str, str, int | None]:
    """(label, explanation, concept id) for a step's text."""
    concept_id = None
    label, _, explanation = text.partition(" — ")
    attached = ATTACHED.search(label)
    if attached:
        concept_id, label = int(attached.group(1)), label[:attached.start()]
    links = [int(value) for value in CONCEPT_LINK.findall(label)]
    if concept_id is None and links:
        concept_id = links[0]
    names = _names(db, set(links) | ({concept_id} if concept_id else set()))
    plain = CONCEPT_LINK.sub(lambda match: names.get(int(match.group(1)), ""), label).strip()
    if not plain and concept_id in names:
        plain = names[concept_id]
    if concept_id is not None and concept_id not in names:
        concept_id = None
    return (plain or "Step")[:140], explanation.strip(), concept_id


def _plain(db: Session, text: str) -> str:
    return step_fields(db, STEP_TYPE.sub(lambda match: match.group(2), text.strip()))[0]


def _resolve(target: str, labels: list[tuple[str, int]]) -> int | None:
    """The step a branch points at: the one with that text, else the first that starts with it."""
    wanted = target.strip().casefold()
    for label, index in labels:
        if label.casefold() == wanted:
            return index
    if len(wanted) >= 3:
        for label, index in labels:
            if label.casefold().startswith(wanted):
                return index
    return None


@dataclass
class Owner:
    """What a flowchart is written in: a concept page (column "concept_id") or a note ("note_id")."""

    column: str
    id: int
    name: str


def _sync_chart(db: Session, owner: Owner, block_id: str, name: str, steps: list[Step], folder_id: int | None, kept: set[int], detail: bool = False) -> models.Flowchart:
    chart = db.query(models.Flowchart).filter(getattr(models.Flowchart, owner.column) == owner.id, models.Flowchart.source_block_id == block_id).first()
    if chart is None:
        chart = models.Flowchart(name=name[:140] or owner.name, description="", folder_id=folder_id, source_block_id=block_id, **{owner.column: owner.id})
        db.add(chart)
        db.flush()
    else:
        # A /flowchart line names its flowchart; a detailed one keeps the name it was given (its step's, at first).
        chart.folder_id = folder_id
        if not detail:
            chart.name = name[:140] or owner.name
    kept.add(chart.id)

    # The steps, then the new steps that branches point at; each kept by the line it's written on.
    specs: list[tuple[str, str, str | None]] = [(step.block_id, step.text, step.kind) for step in steps]
    labels = [(step_fields(db, step.text)[0], index) for index, step in enumerate(steps)]
    arrows: list[tuple[int, int, str, str | None]] = []
    for index, step in enumerate(steps):
        for branch in step.branches:
            target = _resolve(_plain(db, branch.target), labels)
            if target is None:
                typed = STEP_TYPE.match(branch.target)
                specs.append((branch.block_id, typed.group(2) if typed else branch.target, TYPE_FOR_WORD[typed.group(1).lower()] if typed else None))
                target = len(specs) - 1
                labels.append((_plain(db, branch.target), target))
            if target != index:
                arrows.append((index, target, branch.edge_type, branch.label))
        if not step.branches and not step.stop and index + 1 < len(steps):
            arrows.append((index, index + 1, "normal", None))

    existing = {node.source_block_id: node for node in chart.nodes if node.source_block_id}
    for node in list(chart.nodes):
        if node.source_block_id not in {spec[0] for spec in specs}:
            db.delete(node)
    for edge in list(chart.edges):
        db.delete(edge)
    db.flush()

    nodes: list[models.FlowNode] = []
    for index, (source, text, kind) in enumerate(specs):
        label, explanation, concept_id = step_fields(db, text)
        written = len(steps[index].branches) if index < len(steps) else 0
        out = sum(1 for arrow in arrows if arrow[0] == index)
        node_type = kind or infer_kind(label, index, written, out)
        node = existing.get(source)
        if node is None:
            node = models.FlowNode(flowchart_id=chart.id, label=label, source_block_id=source)
            db.add(node)
        node.label, node.description, node.concept_id, node.node_type = label, explanation, concept_id, node_type
        detail = steps[index].detail if index < len(steps) else []
        node.child_flowchart_id = _sync_chart(db, owner, source, label, detail, folder_id, kept, detail=True).id if detail else None
        nodes.append(node)
    db.flush()
    for source, target, edge_type, label in arrows:
        db.add(models.FlowEdge(flowchart_id=chart.id, source_node_id=nodes[source].id, target_node_id=nodes[target].id, edge_type=edge_type, label=label))
    db.flush()
    return chart


def _sync_owner(db: Session, owner: Owner, blocks: list[dict], folder_id: int | None) -> None:
    """Makes the flowcharts written in a page or note match its /flowchart blocks: new ones made, changed ones
    rebuilt, ones whose lines are gone deleted (undo brings them back)."""
    kept: set[int] = set()
    for block_id, name, steps in parse_page(blocks):
        _sync_chart(db, owner, block_id, name, steps, folder_id, kept)
    for chart in db.query(models.Flowchart).filter(getattr(models.Flowchart, owner.column) == owner.id).all():
        if chart.id not in kept:
            db.query(models.FlowNode).filter(models.FlowNode.child_flowchart_id == chart.id).update({"child_flowchart_id": None}, synchronize_session=False)
            db.delete(chart)
    db.flush()


def sync_flowcharts(db: Session, concept: models.Concept) -> None:
    """The flowcharts written on a concept's page."""
    from .promote_service import _concept_files

    entry = _concept_files(db).get(concept.id)
    _sync_owner(db, Owner("concept_id", concept.id, concept.name), list(concept.blocks or []), entry.parent_id if entry is not None else None)


def sync_note_flowcharts(db: Session, note: models.Note) -> None:
    """The flowcharts written in a note: built there and drawn there, like on a concept page."""
    blocks = list(note.blocks or [])
    if not any(flowchart_name(block.get("text", "")) is not None for block in blocks) and not db.query(models.Flowchart.id).filter(models.Flowchart.note_id == note.id).first():
        return
    _sync_owner(db, Owner("note_id", note.id, note.name), blocks, note.folder_id)


# --- writing an existing flowchart as text (once, for flowcharts made on the canvas) -----------------------------


def _step_text(node: models.FlowNode, names: dict[int, str]) -> str:
    label = node.label
    if node.concept_id in names:
        name = names[node.concept_id]
        token = f"[[c:{node.concept_id}]]"
        label = token if label == name else label.replace(name, token, 1) if name in label else f"{label} · {token}"
    return f"{label} — {node.description.strip()}" if node.description and node.description.strip() else label


def serialize(db: Session, chart: models.Flowchart, depth: int, ids, seen: set[int], places: dict) -> list[dict]:
    """The lines that build this flowchart (and, nested under their steps, the detailed flowcharts it opens). places
    records which line each node and detail flowchart was written on: {("node", id): block_id, ("chart", id): ...}."""
    seen.add(chart.id)
    nodes = [node for node in chart.nodes if node.deleted_at is None]
    edges = [edge for edge in chart.edges if edge.deleted_at is None]
    by_id = {node.id: node for node in nodes}
    out: dict[int, list[models.FlowEdge]] = {node.id: [] for node in nodes}
    incoming = {node.id: 0 for node in nodes}
    for edge in sorted(edges, key=lambda item: item.id):
        if edge.source_node_id in by_id and edge.target_node_id in by_id:
            out[edge.source_node_id].append(edge)
            incoming[edge.target_node_id] += 1
    names = _names(db, {node.concept_id for node in nodes if node.concept_id})

    order: list[models.FlowNode] = []
    visited: set[int] = set()

    def walk(node: models.FlowNode) -> None:
        stack = [node]
        while stack:
            current = stack.pop()
            if current.id in visited:
                continue
            visited.add(current.id)
            order.append(current)
            # The plain arrow first, so the main path reads top to bottom.
            following = sorted(out[current.id], key=lambda edge: (edge.edge_type != "normal" or bool(edge.label), edge.id))
            stack.extend(by_id[edge.target_node_id] for edge in reversed(following))

    starts = [node for node in nodes if node.node_type == "start"] or [node for node in nodes if not incoming[node.id]] or nodes[:1]
    for node in sorted(starts, key=lambda item: item.id) + sorted(nodes, key=lambda item: item.id):
        walk(node)

    lines: list[dict] = []
    for index, node in enumerate(order):
        edges_out = out[node.id]
        following = order[index + 1] if index + 1 < len(order) else None
        implicit = len(edges_out) == 1 and edges_out[0].edge_type == "normal" and not edges_out[0].label and following is not None and edges_out[0].target_node_id == following.id
        written = 0 if implicit else len(edges_out)
        text = _step_text(node, names)
        reads_as_arrow = depth > 0 and (ARROW.match(text) or BRANCH.match(text) or STOP.match(text))
        if node.node_type != infer_kind(node.label, index, written, len(edges_out)) or reads_as_arrow or STEP_TYPE.match(text):
            text = f"/{WORD_FOR_TYPE.get(node.node_type, 'process')} {text}"
        line = {"id": ids(), "text": text, "depth": depth, "collapsed": False, "style": "text"}
        places[("node", node.id)] = line["id"]
        lines.append(line)
        if not implicit:
            for edge in edges_out:
                word = arrow_prefix(edge.label, edge.edge_type)
                target = by_id[edge.target_node_id].label
                lines.append({"id": ids(), "text": f"{word}: {target}" if word else f"→ {target}", "depth": depth + 1, "collapsed": False, "style": "text"})
            if not edges_out and following is not None:
                lines.append({"id": ids(), "text": "/stop", "depth": depth + 1, "collapsed": False, "style": "text"})
        child = node.child_flowchart
        if child is not None and child.deleted_at is None and child.id not in seen:
            places[("chart", child.id)] = line["id"]
            lines += serialize(db, child, depth + 1, ids, seen, places)
    return lines


def flowcharts_into_concepts(db: Session, engine=None, vault_ids: list[int] | None = None) -> bool:
    """Flowcharts made on the canvas become /flowchart blocks on a concept page, once: the concept with the
    flowchart's name (or a new one, filed in the flowchart's folder), so they're reached through their concept. Each
    step keeps its record (recall history, position) by the line it's written on. Backs the database up first."""
    from sqlalchemy import func

    from .concept_service import apply_page, new_block_id
    from .database import current_vault
    from .promote_service import file_concept, inbox_folder

    backed_up = False
    if vault_ids is None:
        vault_ids = [row[0] for row in db.query(models.Vault.id).order_by(models.Vault.id)] or [current_vault.get()]
    for vault_id in vault_ids:
        token = current_vault.set(vault_id)
        try:
            # Made on the canvas: written neither on a concept page nor in a note.
            charts = db.query(models.Flowchart).filter(models.Flowchart.concept_id.is_(None), models.Flowchart.note_id.is_(None)).order_by(models.Flowchart.id).all()
            if not charts:
                continue
            if not backed_up and engine is not None:
                from .migrations import backup_database

                backup_database(engine, "flowcharts-into-concepts")
            backed_up = True
            used = {row[0] for row in db.query(models.FlowNode.child_flowchart_id).filter(models.FlowNode.child_flowchart_id.isnot(None))}
            seen: set[int] = set()

            def convert(chart: models.Flowchart) -> None:
                concept = db.query(models.Concept).filter(func.lower(models.Concept.name) == chart.name.lower()).first()
                if concept is None:
                    taken = db.query(models.Concept).execution_options(include_deleted=True).filter(models.Concept.name == chart.name).first()
                    concept = models.Concept(name=f"{chart.name} (flowchart)"[:140] if taken else chart.name, description="", concept_type="mechanism", blocks=[])
                    db.add(concept)
                    db.flush()
                    file_concept(db, concept, chart.folder_id or inbox_folder(db).id)
                places: dict = {}
                line = {"id": new_block_id(), "text": f"flowchart:: {chart.name}", "depth": 0, "collapsed": False, "style": "text"}
                lines = [line] + serialize(db, chart, 1, new_block_id, seen, places)
                chart.concept_id, chart.source_block_id = concept.id, line["id"]
                for (kind, item_id), block_id in places.items():
                    item = db.get(models.FlowNode if kind == "node" else models.Flowchart, item_id)
                    if kind == "node":
                        item.source_block_id = block_id
                    else:
                        item.concept_id, item.source_block_id = concept.id, block_id
                db.flush()
                apply_page(db, concept, list(concept.blocks or []) + lines)

            for chart in charts:
                if chart.id not in used and chart.id not in seen:
                    convert(chart)
            for chart in charts:  # details nothing live opens (or in a loop): written on their own
                if chart.id not in seen and chart.concept_id is None:
                    convert(chart)
            db.commit()
        finally:
            current_vault.reset(token)
    return backed_up
