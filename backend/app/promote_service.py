"""The journal is the raw layer; the file system is what you chose to keep.

A bullet marked to be sent (and the bullets under it) is promoted out of its note into the file system: as a concept
page, a note, an addition to an existing concept's page, or a flowchart. The branch moves; a link bullet is left in
its place, so the journal still reads as a record of the day, and the promotion records where the item came from.
Callers run this inside a WorkspaceRoute, so the whole move is one undoable action.
"""

from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
import re

from sqlalchemy.orm import Session

from . import models, schemas
from .concept_service import RELATION, ConceptConflict, _require_unique_name, apply_page
from .flowchart_service import _require_folder, create_flow_edge, create_flow_node, create_flowchart
from .note_service import CONCEPT_LINK, _with_names, create_note


INBOX = "Inbox"
MARKUP = re.compile(r"\*\*(.+?)\*\*|\*(.+?)\*")
TYPED_LINK = re.compile(r"\[\[(?!c:\d+\]\])([^\[\]\n]+?)\]\]")
OTHER_LINK = re.compile(r"\[\[[nf]:\d+\]\]")


class PromoteError(ValueError):
    pass


class PromoteConflict(PromoteError):
    """A concept with that name already exists; promote the branch into it instead."""

    def __init__(self, concept_id: int):
        super().__init__("A concept with that name already exists")
        self.concept_id = concept_id


# --- journal ----------------------------------------------------------------------------------------------------


def journal_name(day: date) -> str:
    """A daily note's name: the date as month/day/year, like 1/1/2026."""
    return f"{day.month}/{day.day}/{day.year}"


def old_journal_name(day: date) -> str:
    """How daily notes were named at first ("Wed 4 Nov 2026"); renamed at startup unless renamed by hand."""
    return f"{day:%a} {day.day} {day:%b %Y}"


def clock_time(hour: int, minute: int) -> str:
    """The time in a journal note's preset name, on the 24-hour clock: "19:36", "09:12"."""
    return f"{hour:02d}:{minute:02d}"


def today_note(db: Session, day: date, name: str | None = None) -> models.Note:
    """The daily note for day, created on first use. One moved to Trash comes back rather than a second one."""
    note = db.query(models.Note).filter(models.Note.journal_date == day).first()
    if note is None:
        trashed = db.query(models.Note).execution_options(include_deleted=True).filter(
            models.Note.journal_date == day, models.Note.deleted_at.isnot(None)
        ).first()
        if trashed is not None:
            from .workspace_service import restore

            if trashed.trash_batch_id is not None:
                restore(db, trashed.trash_batch_id)
            else:
                trashed.deleted_at = None
                db.commit()
            db.refresh(trashed)
            return trashed
    if note is None:
        note = models.Note(name=(name or "").strip() or journal_name(day), folder_id=None, sort_order=0, blocks=[], journal_date=day)
        db.add(note)
        db.commit()
        db.refresh(note)
    return note


def _local_day(stored: datetime) -> date:
    """The day it was here at a stored (UTC) time."""
    return (stored if stored.tzinfo else stored.replace(tzinfo=timezone.utc)).astimezone().date()


def journal(db: Session) -> list[models.Note]:
    """Every note, newest first: the Journal lists them all by date, filed into a folder or not."""
    notes = db.query(models.Note).all()
    return sorted(notes, key=lambda note: (note.journal_date or _local_day(note.created_at), note.created_at), reverse=True)


# --- helpers ----------------------------------------------------------------------------------------------------


def plain(db: Session, text: str) -> str:
    """A bullet as plain words: concept links by name, typed [[names]] and formatting markers removed."""
    text = OTHER_LINK.sub("", _with_names(db, text))
    text = TYPED_LINK.sub(lambda match: match.group(1), text)
    text = MARKUP.sub(lambda match: match.group(1) or match.group(2), text)
    return " ".join(text.replace("→", " ").split())


def _branch(blocks: list[dict], block_id: str) -> tuple[int, int]:
    index = next((position for position, block in enumerate(blocks) if block.get("id") == block_id), None)
    if index is None:
        raise PromoteError("That bullet is no longer in the note")
    end = index + 1
    while end < len(blocks) and blocks[end].get("depth", 0) > blocks[index].get("depth", 0):
        end += 1
    return index, end


def _rebase(blocks: list[dict], base: int) -> list[dict]:
    """Lines moved to a concept page: shifted so the shallowest sits at depth 0, without the send mark. Text lines
    stay text and bullets stay bullets, as they were written in the journal."""
    moved = []
    previous = -1
    for block in blocks:
        depth = max(0, min(block.get("depth", 0) - base, previous + 1))
        previous = depth
        item = {key: value for key, value in block.items() if key != "kind"}
        moved.append({**item, "depth": depth})
    return moved


def _written(blocks: list[dict]) -> list[dict]:
    """Without the blank lines at the start and end: a part of a new concept left blank adds nothing to its page."""
    lines = list(blocks)
    while lines and not lines[-1].get("text", "").strip():
        lines.pop()
    while lines and not lines[0].get("text", "").strip() and (len(lines) == 1 or lines[1].get("depth", 0) <= lines[0].get("depth", 0)):
        lines.pop(0)
    return lines


def _cited(blocks: list[dict]) -> set[int]:
    return {int(match) for block in blocks for match in CONCEPT_LINK.findall(block.get("text", ""))}


def inbox_folder(db: Session) -> models.KnowledgeEntry:
    """The top-level "Inbox" folder promoted items land in by default, created on first use."""
    inbox = db.query(models.KnowledgeEntry).filter(
        models.KnowledgeEntry.parent_id.is_(None), models.KnowledgeEntry.entry_type == "folder", models.KnowledgeEntry.name == INBOX
    ).first()
    if inbox is None:
        siblings = db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.parent_id.is_(None)).all()
        inbox = models.KnowledgeEntry(name=INBOX, entry_type="folder", parent_id=None, sort_order=max((item.sort_order for item in siblings), default=-1) + 1)
        db.add(inbox)
        db.flush()
    return inbox


# --- filing concepts by their connections ------------------------------------------------------------------------



@dataclass
class Placement:
    """Where a concept was filed. A cluster is a group of connected concepts given a folder of their own."""

    folder_id: int
    folder_name: str
    cluster: bool = False
    grouped: list[int] = field(default_factory=list)

    @property
    def notice(self) -> str | None:
        return f"Grouped {len(self.grouped) + 1} concepts into {self.folder_name}" if self.cluster else None


def _concept_files(db: Session) -> dict[int, models.KnowledgeEntry]:
    files: dict[int, models.KnowledgeEntry] = {}
    for entry in db.query(models.KnowledgeEntry).filter(
        models.KnowledgeEntry.entry_type == "concept", models.KnowledgeEntry.concept_id.isnot(None)
    ).order_by(models.KnowledgeEntry.id):
        files.setdefault(entry.concept_id, entry)
    return files


def connections(db: Session, concept_id: int | None, near: set[int] | list[int] = ()) -> Counter[int]:
    """How strongly other concepts connect to this one: a relationship either way counts 2, being cited near it in
    the same note branch counts 1. Only live concepts count."""
    weights: Counter[int] = Counter()
    if concept_id is not None:
        for relation in db.query(models.Relationship).filter(
            (models.Relationship.source_concept_id == concept_id) | (models.Relationship.target_concept_id == concept_id)
        ):
            other = relation.target_concept_id if relation.source_concept_id == concept_id else relation.source_concept_id
            if other != concept_id:
                weights[other] += 2
    for other in near:
        if other != concept_id:
            weights[other] += 1
    if not weights:
        return weights
    live = {row[0] for row in db.query(models.Concept.id).filter(models.Concept.id.in_(list(weights)))}
    return Counter({other: weight for other, weight in weights.items() if other in live})


def _hub(db: Session, members: list[int], new_degree: int, connected: set[int]) -> int | None:
    """The most connected member of a cluster; None stands for the concept being placed when it wins. Ties go to an
    existing concept, then the oldest."""
    inside = set(members)
    degree = Counter({member: (1 if member in connected else 0) for member in members})
    for relation in db.query(models.Relationship).filter(
        models.Relationship.source_concept_id.in_(members), models.Relationship.target_concept_id.in_(members)
    ):
        if relation.source_concept_id in inside and relation.target_concept_id in inside:
            degree[relation.source_concept_id] += 1
            degree[relation.target_concept_id] += 1
    best = max(members, key=lambda member: (degree[member], -member)) if members else None
    return None if best is None or new_degree > degree[best] else best


def plan_placement(db: Session, concept_id: int | None, name: str, weights: Counter[int]):
    """Where filing automatically would put a concept, without changing anything. Returns (kind, folder_id, name,
    members): "folder" (the folder most of its connections live in), "cluster" (its connections only sit in Inbox or
    nowhere: a top-level folder named after the most connected of them, existing or not, with those members), or
    "inbox"."""
    files = _concept_files(db)
    folders = {entry.id: entry for entry in db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.entry_type == "folder")}
    inbox_id = next((entry.id for entry in folders.values() if entry.parent_id is None and entry.name == INBOX), None)
    votes: Counter[int] = Counter()
    loose: list[int] = []
    for other, weight in weights.items():
        entry = files.get(other)
        parent = entry.parent_id if entry is not None else None
        if parent is not None and parent != inbox_id and parent in folders:
            votes[parent] += weight
        else:
            loose.append(other)
    if votes:
        best = max(votes, key=lambda folder: (votes[folder], -folder))
        return "folder", best, folders[best].name, []
    if loose:
        members = sorted(set(loose))
        hub = _hub(db, members, len(members), set(weights))
        hub_name = name if hub is None else db.query(models.Concept).filter(models.Concept.id == hub).one().name
        existing = next((entry for entry in folders.values() if entry.parent_id is None and entry.name == hub_name and entry.id != inbox_id), None)
        return "cluster", existing.id if existing else None, hub_name, [member for member in members if member != concept_id]
    return "inbox", inbox_id, INBOX, []


def _append_order(db: Session, parent_id: int | None) -> int:
    siblings = db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.parent_id == parent_id).all()
    return max((item.sort_order for item in siblings), default=-1) + 1


def folder_by_name(db: Session, name: str) -> models.KnowledgeEntry:
    """The folder written in "concept{…}": matched by its name or its path ("Algorithms / Graphs"), ignoring case;
    the Inbox by "Inbox"; otherwise a new top-level folder with that name."""
    wanted = " / ".join(part.strip() for part in name.split("/") if part.strip()).casefold()
    if wanted == INBOX.casefold():
        return inbox_folder(db)
    folders = {entry.id: entry for entry in db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.entry_type == "folder")}

    def path(entry: models.KnowledgeEntry) -> str:
        parts, seen = [], set()
        while entry is not None and entry.id not in seen:
            seen.add(entry.id)
            parts.insert(0, entry.name)
            entry = folders.get(entry.parent_id) if entry.parent_id is not None else None
        return " / ".join(parts)

    ordered = sorted(folders.values(), key=lambda entry: (path(entry).count(" / "), entry.id))
    for entry in ordered:
        if path(entry).casefold() == wanted:
            return entry
    for entry in ordered:
        if entry.name.casefold() == wanted:
            return entry
    folder = models.KnowledgeEntry(name=name.strip()[:140], entry_type="folder", parent_id=None, sort_order=_append_order(db, None))
    db.add(folder)
    db.flush()
    return folder


def file_concept(db: Session, concept: models.Concept, folder_id: int) -> models.KnowledgeEntry:
    """Gives a concept a concept file in folder_id (moving its existing one there), marked new until opened."""
    entry = _concept_files(db).get(concept.id)
    if entry is None:
        entry = models.KnowledgeEntry(name=concept.name, concept_id=concept.id, entry_type="concept", parent_id=folder_id, sort_order=_append_order(db, folder_id), is_new=True)
        db.add(entry)
    elif entry.parent_id != folder_id:
        entry.parent_id, entry.sort_order, entry.is_new = folder_id, _append_order(db, folder_id), True
    db.flush()
    return entry


def place_concept(db: Session, concept: models.Concept, near: set[int] | list[int] = ()) -> Placement:
    """Files a concept by its connections (see plan_placement), making a cluster's folder and moving its members out of
    the Inbox when needed."""
    kind, folder_id, folder_name, members = plan_placement(db, concept.id, concept.name, connections(db, concept.id, near))
    if kind == "inbox":
        folder_id = inbox_folder(db).id
    elif folder_id is None:
        folder = models.KnowledgeEntry(name=folder_name, entry_type="folder", parent_id=None, sort_order=_append_order(db, None))
        db.add(folder)
        db.flush()
        folder_id = folder.id
    file_concept(db, concept, folder_id)
    for member in members:
        other = db.query(models.Concept).filter(models.Concept.id == member).first()
        if other is not None:
            file_concept(db, other, folder_id)
    return Placement(folder_id=folder_id, folder_name=folder_name, cluster=kind == "cluster", grouped=members)


def file_unfiled_concepts(db: Session, engine=None) -> bool:
    """Concepts without a concept file are filed by their connections, once, vault by vault: first those whose
    connections already live in a folder, repeatedly (so chains resolve), then clusters, then the Inbox. Backs the
    database up before the first change. Returns whether anything was filed."""
    from .database import current_vault

    backed_up = False
    for vault in db.query(models.Vault).order_by(models.Vault.id).all():
        token = current_vault.set(vault.id)
        try:
            files = _concept_files(db)
            pending = [concept for concept in db.query(models.Concept).order_by(models.Concept.id) if concept.id not in files]
            if not pending:
                continue
            if not backed_up and engine is not None:
                from .migrations import backup_database

                backup_database(engine, "concept-files")
            backed_up = True
            progress = True
            while progress and pending:
                progress = False
                for concept in list(pending):
                    kind, folder_id, _name, _members = plan_placement(db, concept.id, concept.name, connections(db, concept.id))
                    if kind == "folder":
                        file_concept(db, concept, folder_id)
                        pending.remove(concept)
                        progress = True
            for concept in pending:
                if concept.id not in _concept_files(db):
                    place_concept(db, concept)
            db.commit()
        finally:
            current_vault.reset(token)
    return backed_up


def _top_branch(blocks: list[dict], index: int) -> tuple[int, int]:
    """The top-level branch (a depth-0 line and everything under it) that contains the line at index."""
    start = index
    while start > 0 and blocks[start].get("depth", 0) > 0:
        start -= 1
    end = start + 1
    while end < len(blocks) and blocks[end].get("depth", 0) > 0:
        end += 1
    return start, end


def branch_near(blocks: list[dict], index: int) -> set[int]:
    """Concepts cited in the same top-level branch of a note as the line at index."""
    start, end = _top_branch(blocks, index)
    return _cited(blocks[start:end])


def _branch_weights(blocks: list[dict], index: int, end: int) -> Counter[int]:
    """Connections a concept made from a branch will have: its "type:: [[…]]" lines (2) and what's cited nearby (1)."""
    weights: Counter[int] = Counter()
    for block in blocks[index + 1:end]:
        if RELATION.match(block.get("text", "")):
            for target in CONCEPT_LINK.findall(block.get("text", "")):
                weights[int(target)] += 2
    for other in branch_near(blocks, index):
        weights[other] += 1
    return weights


def suggestion(db: Session, note: models.Note, block_id: str) -> schemas.PromoteSuggestion:
    """The folder a branch probably belongs in: where its cited concepts' files, and other things citing them, live."""
    index, end = _branch(note.blocks or [], block_id)
    cited = _cited(note.blocks[index:end])
    votes: Counter[int] = Counter()
    if cited:
        for entry in db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.concept_id.in_(cited), models.KnowledgeEntry.entry_type == "concept"):
            if entry.parent_id is not None:
                votes[entry.parent_id] += 2
        for other in db.query(models.Note).filter(models.Note.id != note.id, models.Note.folder_id.isnot(None)):
            if _cited(other.blocks or []) & cited:
                votes[other.folder_id] += 1
        for node in db.query(models.FlowNode).filter(models.FlowNode.concept_id.in_(cited)):
            chart = db.query(models.Flowchart).filter(models.Flowchart.id == node.flowchart_id).first()
            if chart is not None and chart.folder_id is not None:
                votes[chart.folder_id] += 1
    folders = {entry.id: entry for entry in db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.entry_type == "folder")}
    kind, _folder_id, place_name, _members = plan_placement(db, None, plain(db, note.blocks[index].get("text", "")), _branch_weights(note.blocks, index, end))
    concept_place = f"New folder “{place_name}”" if kind == "cluster" and _folder_id is None else place_name
    for folder_id, _count in votes.most_common():
        if folder_id in folders and folders[folder_id].name != INBOX:
            return schemas.PromoteSuggestion(folder_id=folder_id, folder_name=folders[folder_id].name, inbox=False, concept_place=concept_place)
    existing_inbox = next((entry for entry in folders.values() if entry.parent_id is None and entry.name == INBOX), None)
    return schemas.PromoteSuggestion(folder_id=existing_inbox.id if existing_inbox else None, folder_name=INBOX, inbox=True, concept_place=concept_place)


# --- promoting --------------------------------------------------------------------------------------------------


def promote(db: Session, note: models.Note, payload: schemas.PromoteRequest) -> schemas.PromoteResult:
    blocks = list(note.blocks or [])
    index, end = _branch(blocks, payload.block_id)
    bullet = blocks[index]
    base = bullet.get("depth", 0)
    children = _rebase(_written(blocks[index + 1:end]), base + 1)
    name = (payload.name or plain(db, bullet.get("text", "")))[:140].strip()

    notice = None

    def folder_id() -> int:
        """A note's or flowchart's folder: the one chosen, the suggested one when automatic, or the Inbox."""
        if payload.folder_id is not None:
            _require_folder(db, payload.folder_id)
            return payload.folder_id
        if payload.auto:
            suggested = suggestion(db, note, payload.block_id)
            if not suggested.inbox and suggested.folder_id is not None:
                return suggested.folder_id
        return inbox_folder(db).id

    if payload.kind == "concept_addition":
        concept = db.query(models.Concept).filter(models.Concept.id == payload.concept_id).first() if payload.concept_id else None
        if concept is None:
            raise PromoteError("Choose the concept to add this to")
        apply_page(db, concept, list(concept.blocks or []) + _rebase(_written(blocks[index:end]), base))
        item_id, item_name, folder, link = concept.id, concept.name, None, f"→ added to [[c:{concept.id}]]"
    else:
        if not name:
            raise PromoteError("Give it a name first")
        if payload.kind == "concept":
            try:
                _require_unique_name(db, name)
            except ConceptConflict:
                existing = db.query(models.Concept).filter(models.Concept.name == name).first()
                raise PromoteConflict(existing.id) from None
            concept = models.Concept(name=name, concept_type="concept", description="", blocks=[])
            db.add(concept)
            db.flush()
            apply_page(db, concept, children)
            if payload.folder_id is None and payload.folder_name and payload.folder_name.strip():
                folder = folder_by_name(db, payload.folder_name).id
                file_concept(db, concept, folder)
            elif payload.folder_id is None and payload.auto:
                # Its relationships exist now, so it is filed by them and by what's cited near it in the note.
                placement = place_concept(db, concept, branch_near(blocks, index) - {concept.id})
                folder, notice = placement.folder_id, placement.notice
            else:
                folder = payload.folder_id if payload.folder_id is not None else inbox_folder(db).id
                if payload.folder_id is not None:
                    _require_folder(db, folder)
                file_concept(db, concept, folder)
            item_id, item_name, link = concept.id, concept.name, f"→ [[c:{concept.id}]]"
        elif payload.kind == "note":
            folder = folder_id()
            created = create_note(db, schemas.NoteCreate(name=name, folder_id=folder))
            created.blocks = children
            created.is_new = True
            item_id, item_name, link = created.id, created.name, f"→ [[n:{created.id}]]"
        else:
            folder = folder_id()
            chart = create_flowchart(db, schemas.FlowchartCreate(name=name, folder_id=folder))
            chart.is_new = True
            steps = [position for position, block in enumerate(children) if block["depth"] == 0]
            if not steps:
                raise PromoteError("A flowchart needs at least one step under the bullet")
            previous = None
            for number, start in enumerate(steps):
                stop = steps[number + 1] if number + 1 < len(steps) else len(children)
                label = plain(db, children[start]["text"])[:140] or f"Step {number + 1}"
                description = "\n".join(plain(db, child["text"]) for child in children[start + 1:stop] if child["text"].strip())
                node = create_flow_node(db, chart, schemas.FlowNodeCreate(label=label, description=description))
                if previous is not None:
                    create_flow_edge(db, chart, schemas.FlowEdgeCreate(source_node_id=previous.id, target_node_id=node.id))
                previous = node
            item_id, item_name, link = chart.id, chart.name, f"→ [[f:{chart.id}]]"

    note.blocks = blocks[:index] + [{"id": bullet["id"], "text": link, "depth": base, "collapsed": False}] + blocks[end:]
    db.add(models.Promotion(kind=payload.kind, item_id=item_id, source_note_id=note.id, source_block_id=bullet["id"]))
    db.flush()
    db.refresh(note)
    return schemas.PromoteResult(note=schemas.NoteDetail.model_validate(note), kind=payload.kind, item_id=item_id, item_name=item_name, folder_id=folder, notice=notice)


def mark_seen(db: Session, kind: str, item_id: int) -> None:
    """Opened: it is no longer new. Changes nothing else (not even when it was last updated), so undo history is
    unaffected."""
    from sqlalchemy import update

    if kind == "concept":
        table, condition = models.KnowledgeEntry.__table__, models.KnowledgeEntry.__table__.c.concept_id == item_id
    else:
        model = models.Note if kind == "note" else models.Flowchart
        table, condition = model.__table__, model.__table__.c.id == item_id
    values = {"is_new": False}
    if "updated_at" in table.c:
        values["updated_at"] = table.c.updated_at
    db.execute(update(table).where(condition, table.c.is_new.is_(True)).values(**values))
    db.commit()


def origin(db: Session, kind: str, item_id: int) -> schemas.PromotionOrigin | None:
    """Where a concept, note or flowchart was created from, if it was promoted out of a note. Additions to an
    existing concept don't count: they are not where it came from."""
    row = (
        db.query(models.Promotion)
        .filter(models.Promotion.kind == kind, models.Promotion.item_id == item_id)
        .order_by(models.Promotion.id)
        .first()
    )
    if row is None:
        return None
    source = db.query(models.Note).execution_options(include_deleted=True).filter(models.Note.id == row.source_note_id).first()
    if source is None:
        return None
    return schemas.PromotionOrigin(
        kind=row.kind, source_note_id=source.id, source_note_name=source.name, source_block_id=row.source_block_id,
        journal_date=source.journal_date, created_at=row.created_at,
    )
