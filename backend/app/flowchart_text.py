"""Flowcharts written as text, in a note or on a concept page.

A line "/flowchart Name" (stored as "flowchart:: Name") starts one. The lines indented under it are its steps:

    /flowchart Binary search
        Set low and high to the ends -> Look at the middle
        Is it the target?
            yes -> Found it
            no -> Target smaller?
                yes -> Move high below the middle -> back to middle
                no -> Move low above the middle -> back to middle

- Steps run top to bottom, and "->" chains them on one line: each points to the next.
- A step ending in "?" is a question. Its branches go indented under it, "label -> step -> step…"; a branch can
  branch again (indent under it). The words yes, no, success, failure and retry give the arrow that kind;
  "PASS (success) -> …" gives a label and a kind.
- "back to <words>" points back at an earlier step: a few words of its name are enough.
- A step written exactly like another one is that step (paths join there).
- "-> <step>" under any step is an arrow from it instead of the arrow to the next line; "/stop" under it: no arrow.
- Other lines under a step (not a question) are a more detailed flowchart opened from it, written the same way.
- A step can start with its kind: /start, /end, /process, /decision, /io, /data, /external, /sub. Otherwise the first
  step is the start, a step nothing leaves is an end, and "?" or two or more branches make a question.
- "Step — explanation" gives the step an explanation; [[Concept]] links the step to a concept, and "Step · [[Concept]]"
  links it without putting the name in the step.
- The first way of writing them still reads the same: "yes: <step>" / "→ <step>" under a step.

The text is the only source: saving rebuilds the flowchart, keeping each step's record (its recall history and
position) by its name, and by the line it's on when it was reworded (see match_steps).
"""

import re
from collections import Counter, defaultdict, deque
from dataclasses import dataclass, field
from difflib import SequenceMatcher

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import models

FLOWCHART_LINE = re.compile(r"^\s*flowchart::\s*(.*?)\s*$", re.I)
STEP_TYPE = re.compile(r"^/(start|end|process|decision|io|data|external|sub)(?:\s+|$)(.*)$", re.I | re.S)
ARROW = re.compile(r"^(?:→|->)\s*(.+)$")
CHAIN = re.compile(r"\s*(?:->|→)\s*")
BACK = re.compile(r"^back\s+to\s+(.+)$", re.I)
# Under a question: "yes -> …", "PASS (success) -> …".
LABELLED = re.compile(r"^([^:\[\]→>]{1,40}?)\s*(?:->|→)\s*(.+)$")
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
class Node:
    """A step: kept by key, the line it's written on (with "#n" for the nth step of a chain on that line)."""

    key: str
    text: str
    kind: str | None = None
    branches: int = 0
    stop: bool = False
    detail: "Graph | None" = None


@dataclass
class Graph:
    nodes: list[Node] = field(default_factory=list)
    # (from, to, edge type, label), by index into nodes.
    edges: list[tuple[int, int, str, str | None]] = field(default_factory=list)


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


def _is_question(node: Node) -> bool:
    return node.kind == "decision" or node.text.rstrip().endswith("?")


def parse_graph(blocks: list[dict], depth: int, plain=lambda text: text) -> Graph:
    """The flowchart written in these lines (its steps at depth). plain turns a step's text into its name, for
    matching "back to …" and steps written twice."""
    graph = Graph()

    def add(key: str, text: str) -> int:
        kind = None
        typed = STEP_TYPE.match(text)
        if typed:
            kind, text = TYPE_FOR_WORD[typed.group(1).lower()], typed.group(2).strip()
        graph.nodes.append(Node(key, text, kind))
        return len(graph.nodes) - 1

    def name(index: int) -> str:
        return plain(graph.nodes[index].text).casefold()

    def exact(text: str) -> int | None:
        wanted = plain(STEP_TYPE.sub(lambda match: match.group(2), text.strip())).casefold()
        return next((index for index in range(len(graph.nodes)) if name(index) == wanted), None)

    def loose(text: str) -> int | None:
        """"back to middle": the step with that name, else the first whose name starts with or contains the words."""
        found = exact(text)
        if found is not None:
            return found
        wanted = plain(text.strip()).casefold()
        if len(wanted) < 3:
            return None
        for test in (lambda item: item.startswith(wanted), lambda item: wanted in item):
            found = next((index for index in range(len(graph.nodes)) if test(name(index))), None)
            if found is not None:
                return found
        return None

    def link(source: int | None, target: int, edge_type: str = "normal", label: str | None = None) -> None:
        if source is not None and source != target:
            graph.edges.append((source, target, edge_type, label))

    def branch(source: int, key: str, label: str | None, edge_type: str, rest: str, under: list[dict], level: int, old: bool) -> None:
        """An arrow out of source, then the steps chained after it, then what's indented under the last of them."""
        graph.nodes[source].branches += 1
        current: int | None = source
        for position, part in enumerate(item for item in CHAIN.split(rest) if item.strip()):
            back = BACK.match(part)
            target = loose(back.group(1)) if back else loose(part) if old and position == 0 else exact(part)
            if target is None:
                target = add(key if position == 0 else f"{key}#{position}", back.group(1) if back else part)
            link(current, target, edge_type, label)
            edge_type, label = "normal", None
            current = None if back else target
            if back:
                break
        if current is not None and under:
            children(current, under, level + 1)

    def children(owner: int, under: list[dict], level: int) -> None:
        """What's written under a step: its branches, /stop, or (anything else) a more detailed flowchart."""
        detail: list[dict] = []
        for child, child_under in _groups(under, level):
            line = (child.get("text") or "").strip()
            if not line:
                continue
            if STOP.match(line):
                graph.nodes[owner].stop = True
                continue
            if not STEP_TYPE.match(line):
                lead, old, labelled = ARROW.match(line), BRANCH.match(line), LABELLED.match(line)
                if lead:
                    branch(owner, child["id"], None, "normal", lead.group(1), child_under, level, old=True)
                    continue
                if old and not labelled:
                    label, edge_type = arrow_parts(old.group(1).strip())
                    branch(owner, child["id"], label, edge_type, old.group(2), child_under, level, old=True)
                    continue
                if labelled and _is_question(graph.nodes[owner]):
                    label, edge_type = arrow_parts(labelled.group(1).strip())
                    branch(owner, child["id"], label, edge_type, labelled.group(2), child_under, level, old=False)
                    continue
            detail += [child, *child_under]
        if detail:
            graph.nodes[owner].detail = parse_graph(detail, level, plain)

    # First every step written on the lines themselves (so a branch can point at one written further down)...
    rows = []
    for block, under in _groups(blocks, depth):
        text = (block.get("text") or "").strip()
        if not text:
            continue
        parts: list[int | str] = []
        for position, part in enumerate(item for item in CHAIN.split(text) if item.strip()):
            back = BACK.match(part)
            if back:
                parts.append(back.group(1))  # a step's name to point back at
                break
            parts.append(add(block["id"] if position == 0 else f"{block['id']}#{position}", part))
        rows.append((under, parts))
    # ...then the arrows: line to line, along each chain, and the branches under each line.
    previous: int | None = None
    for under, parts in rows:
        current = previous
        for part in parts:
            target = loose(part) if isinstance(part, str) else part
            if target is None:
                continue
            link(current, target)
            current = None if isinstance(part, str) else target
        if current is not None and under:
            children(current, under, depth + 1)
        node = graph.nodes[current] if current is not None else None
        previous = current if node is not None and not node.branches and not node.stop else None
    return graph


def parse_page(blocks: list[dict], plain=lambda text: text) -> list[tuple[str, str, Graph]]:
    """Every flowchart on a page: (its line's block id, its name, its steps and arrows)."""
    found = []
    for index, block in enumerate(blocks):
        title = flowchart_name(block.get("text", ""))
        if title is None:
            continue
        depth = block.get("depth", 0)
        under = []
        for later in blocks[index + 1:]:
            if later.get("depth", 0) <= depth:
                break
            under.append(later)
        found.append((block["id"], title, parse_graph(under, depth + 1, plain)))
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


@dataclass
class Owner:
    """What a flowchart is written in: a concept page (column "concept_id") or a note ("note_id")."""

    column: str
    id: int
    name: str


def line_of(key: str) -> str:
    """The line a step is written on, from its key ("line#2": the third step chained on it)."""
    return key.split("#", 1)[0]


def match_steps(existing: list[tuple[str, str]], steps: list[tuple[str, str]]) -> dict[int, int]:
    """Which existing step (key, label) each written step (key, label) is, by index. A step is the one with its name:
    in the same place, else on the same line, else on another line (it was moved). What's left on a line was reworded:
    in order when as many steps are left as were there, else the most alike."""
    found: dict[int, int] = {}
    free = list(range(len(existing)))

    def take(same) -> None:
        for index, step in enumerate(steps):
            if index not in found:
                old = next((item for item in free if same(existing[item], step)), None)
                if old is not None:
                    found[index] = old
                    free.remove(old)

    def named(old, new) -> bool:
        return old[1].casefold() == new[1].casefold()

    take(lambda old, new: named(old, new) and old[0] == new[0])
    take(lambda old, new: named(old, new) and line_of(old[0]) == line_of(new[0]))
    take(named)
    for line in dict.fromkeys(line_of(key) for key, _label in steps):
        written = [index for index, step in enumerate(steps) if index not in found and line_of(step[0]) == line]
        before = [item for item in free if line_of(existing[item][0]) == line]
        if len(written) == len(before):
            pairs = list(zip(written, before))
        else:
            alike = sorted(
                ((SequenceMatcher(None, existing[old][1].casefold(), steps[new][1].casefold()).ratio(), new, old) for new in written for old in before),
                key=lambda item: -item[0],
            )
            pairs, used = [], set()
            for ratio, new, old in alike:
                if ratio >= 0.5 and ("new", new) not in used and ("old", old) not in used:
                    pairs.append((new, old))
                    used |= {("new", new), ("old", old)}
        for new, old in pairs:
            found[new] = old
            free.remove(old)
    return found


def _next_id(db: Session, table, *references) -> int:
    """An id no row has and nothing refers to: SQLite hands out a deleted step's id again, and its recall history
    with it."""
    highest = [db.execute(select(func.max(column))).scalar() for column in (table.c.id, *references)]
    return max((value for value in highest if value is not None), default=0) + 1


def _revive(db: Session, chart: models.Flowchart) -> None:
    """Takes a flowchart whose text is still there back out of Trash (with the steps and arrows trashed with it)."""
    batch = chart.trash_batch_id
    chart.deleted_at, chart.trash_batch_id = None, None
    for model in (models.FlowNode, models.FlowEdge):
        for row in db.query(model).execution_options(include_deleted=True).filter(model.flowchart_id == chart.id, model.trash_batch_id == batch):
            row.deleted_at, row.trash_batch_id = None, None
    db.flush()
    db.expire(chart)


def _sync_chart(db: Session, owner: Owner, block_id: str, name: str, graph: Graph, folder_id: int | None, kept: set[int], detail_of: models.FlowNode | None = None) -> models.Flowchart:
    """Builds one flowchart from its text. detail_of: the step it's the detailed flowchart of (None: a /flowchart line)."""
    written_here = db.query(models.Flowchart).execution_options(include_deleted=True).filter(getattr(models.Flowchart, owner.column) == owner.id)
    if detail_of is None:
        written_here = written_here.filter(models.Flowchart.source_block_id == block_id)
    else:
        written_here = written_here.filter(models.Flowchart.id == detail_of.child_flowchart_id)
    found = [item for item in written_here.order_by(models.Flowchart.id) if item.id not in kept]
    chart = next((item for item in found if item.deleted_at is None), found[0] if found else None)
    if chart is None:
        chart = models.Flowchart(
            id=_next_id(db, models.Flowchart.__table__, models.RecallFlowchart.__table__.c.flowchart_id),
            name=name[:140] or owner.name, description="", folder_id=folder_id, source_block_id=block_id, **{owner.column: owner.id},
        )
        db.add(chart)
        db.flush()
    else:
        if chart.deleted_at is not None:
            _revive(db, chart)
        # A /flowchart line names its flowchart; a detailed one keeps the name it was given (its step's, at first).
        chart.folder_id, chart.source_block_id = folder_id, block_id
        if detail_of is None:
            chart.name = name[:140] or owner.name
    kept.add(chart.id)

    fields = [step_fields(db, step.text) for step in graph.nodes]
    before = [node for node in chart.nodes if node.source_block_id]
    matched = match_steps([(node.source_block_id, node.label) for node in before], [(step.key, label) for step, (label, _why, _concept) in zip(graph.nodes, fields)])
    existing = {index: before[old] for index, old in matched.items()}
    staying = {node.id for node in existing.values()}
    for node in list(chart.nodes):
        if node.id not in staying:
            db.delete(node)
    db.flush()

    # Keep unchanged arrows: their IDs are part of the frontend's layout signature.
    from sqlalchemy import inspect

    existing_edges = defaultdict(deque)
    for edge in chart.edges:
        if not inspect(edge).deleted:
            existing_edges[(edge.source_node_id, edge.target_node_id, edge.edge_type, edge.label)].append(edge)
    outgoing = Counter(source for source, _target, _kind, _label in graph.edges)

    nodes: list[models.FlowNode] = []
    for index, step in enumerate(graph.nodes):
        label, explanation, concept_id = fields[index]
        out = outgoing[index]
        node_type = step.kind or infer_kind(label, index, step.branches, out)
        node = existing.get(index)
        if node is None:
            node = models.FlowNode(
                id=_next_id(db, models.FlowNode.__table__, models.FlowNodeMemory.__table__.c.node_id, models.FlowNodeMemoryEvent.__table__.c.node_id),
                flowchart_id=chart.id, label=label, source_block_id=step.key, node_type=node_type,
            )
            db.add(node)
            db.flush()
        node.source_block_id = step.key
        node.label, node.description, node.concept_id, node.node_type = label, explanation, concept_id, node_type
        node.child_flowchart_id = _sync_chart(db, owner, step.key, label, step.detail, folder_id, kept, detail_of=node).id if step.detail and step.detail.nodes else None
        nodes.append(node)
    db.flush()
    for source, target, edge_type, label in graph.edges:
        key = (nodes[source].id, nodes[target].id, edge_type, label)
        if existing_edges[key]:
            existing_edges[key].popleft()
        else:
            db.add(models.FlowEdge(flowchart_id=chart.id, source_node_id=key[0], target_node_id=key[1], edge_type=edge_type, label=label))
    for remaining in existing_edges.values():
        for edge in remaining:
            db.delete(edge)
    db.flush()
    return chart


def _sync_owner(db: Session, owner: Owner, blocks: list[dict], folder_id: int | None) -> None:
    """Makes the flowcharts written in a page or note match its /flowchart blocks: new ones made, changed ones
    rebuilt, ones whose lines are gone deleted (undo brings them back)."""
    kept: set[int] = set()
    for block_id, name, graph in parse_page(blocks, lambda text: _plain(db, text)):
        _sync_chart(db, owner, block_id, name, graph, folder_id, kept)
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
