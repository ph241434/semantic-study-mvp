"""The journal is the raw layer; the file system is what you chose to keep.

A bullet marked to be sent (and the bullets under it) is promoted out of its note into the file system: as a concept
page, a note, an addition to an existing concept's page, or a flowchart. The branch moves; a link bullet is left in
its place, so the journal still reads as a record of the day, and the promotion records where the item came from.
Callers run this inside a WorkspaceRoute, so the whole move is one undoable action.
"""

from collections import Counter
from datetime import date
import re

from sqlalchemy.orm import Session

from . import models, schemas
from .concept_service import ConceptConflict, _require_unique_name, apply_page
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


def today_note(db: Session, day: date) -> models.Note:
    """The daily note for day, created on first use."""
    note = db.query(models.Note).filter(models.Note.journal_date == day).first()
    if note is None:
        note = models.Note(name=journal_name(day), folder_id=None, sort_order=0, blocks=[], journal_date=day)
        db.add(note)
        db.commit()
        db.refresh(note)
    return note


def journal(db: Session) -> list[models.Note]:
    """Daily notes and general (unfiled) notes, newest first."""
    notes = db.query(models.Note).filter((models.Note.journal_date.isnot(None)) | (models.Note.folder_id.is_(None))).all()
    return sorted(notes, key=lambda note: (note.journal_date or note.created_at.date(), note.created_at), reverse=True)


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
    """Bullets moved to a new outline: shifted so the shallowest sits at depth 0, without the send mark."""
    moved = []
    previous = -1
    for block in blocks:
        depth = max(0, min(block.get("depth", 0) - base, previous + 1))
        previous = depth
        item = {key: value for key, value in block.items() if key != "kind"}
        moved.append({**item, "depth": depth})
    return moved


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
    for folder_id, _count in votes.most_common():
        if folder_id in folders and folders[folder_id].name != INBOX:
            return schemas.PromoteSuggestion(folder_id=folder_id, folder_name=folders[folder_id].name, inbox=False)
    existing_inbox = next((entry for entry in folders.values() if entry.parent_id is None and entry.name == INBOX), None)
    return schemas.PromoteSuggestion(folder_id=existing_inbox.id if existing_inbox else None, folder_name=INBOX, inbox=True)


# --- promoting --------------------------------------------------------------------------------------------------


def promote(db: Session, note: models.Note, payload: schemas.PromoteRequest) -> schemas.PromoteResult:
    blocks = list(note.blocks or [])
    index, end = _branch(blocks, payload.block_id)
    bullet = blocks[index]
    base = bullet.get("depth", 0)
    children = _rebase(blocks[index + 1:end], base + 1)
    name = (payload.name or plain(db, bullet.get("text", "")))[:140].strip()

    def folder_id() -> int:
        if payload.folder_id is not None:
            _require_folder(db, payload.folder_id)
            return payload.folder_id
        return inbox_folder(db).id

    if payload.kind == "concept_addition":
        concept = db.query(models.Concept).filter(models.Concept.id == payload.concept_id).first() if payload.concept_id else None
        if concept is None:
            raise PromoteError("Choose the concept to add this to")
        apply_page(db, concept, list(concept.blocks or []) + _rebase(blocks[index:end], base))
        item_id, item_name, folder, link = concept.id, concept.name, None, f"→ added to [[c:{concept.id}]]"
    else:
        if not name:
            raise PromoteError("Give it a name first")
        folder = folder_id()
        if payload.kind == "concept":
            try:
                _require_unique_name(db, name)
            except ConceptConflict:
                existing = db.query(models.Concept).execution_options(include_deleted=True).filter(models.Concept.name == name).first()
                raise PromoteConflict(existing.id) from None
            concept = models.Concept(name=name, concept_type="concept", description="", blocks=[])
            db.add(concept)
            db.flush()
            apply_page(db, concept, children)
            siblings = db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.parent_id == folder).all()
            db.add(models.KnowledgeEntry(name=name, concept_id=concept.id, entry_type="concept", parent_id=folder, sort_order=max((item.sort_order for item in siblings), default=-1) + 1))
            item_id, item_name, link = concept.id, concept.name, f"→ [[c:{concept.id}]]"
        elif payload.kind == "note":
            created = create_note(db, schemas.NoteCreate(name=name, folder_id=folder))
            created.blocks = children
            item_id, item_name, link = created.id, created.name, f"→ [[n:{created.id}]]"
        else:
            chart = create_flowchart(db, schemas.FlowchartCreate(name=name, folder_id=folder))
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
    return schemas.PromoteResult(note=schemas.NoteDetail.model_validate(note), kind=payload.kind, item_id=item_id, item_name=item_name, folder_id=folder)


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
