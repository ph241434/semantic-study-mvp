"""Outline notes: sidebar files that sit in folders next to flowcharts.

Writes go through WorkspaceRoute (see routers/notes.py), so every change is one undoable action and trashing a note
uses the shared Trash.
"""

import re

from sqlalchemy.orm import Session

from . import models, schemas
from .flowchart_service import _require_folder


CONCEPT_LINK = re.compile(r"\[\[c:(\d+)\]\]")


def get_note(db: Session, note_id: int) -> models.Note | None:
    return db.query(models.Note).filter(models.Note.id == note_id).first()


def list_notes(db: Session) -> list[models.Note]:
    return db.query(models.Note).order_by(models.Note.folder_id, models.Note.sort_order, models.Note.id).all()


def _folder_notes(db: Session, folder_id: int | None) -> list[models.Note]:
    query = db.query(models.Note).filter(
        models.Note.folder_id.is_(None) if folder_id is None else models.Note.folder_id == folder_id
    )
    return query.order_by(models.Note.sort_order, models.Note.id).all()


def create_note(db: Session, note_in: schemas.NoteCreate) -> models.Note:
    _require_folder(db, note_in.folder_id)
    order = max((note.sort_order for note in _folder_notes(db, note_in.folder_id)), default=-1) + 1
    note = models.Note(name=note_in.name, folder_id=note_in.folder_id, sort_order=order, blocks=[])
    db.add(note)
    db.commit()
    db.refresh(note)
    return note


def update_note(db: Session, note: models.Note, note_in: schemas.NoteUpdate) -> models.Note:
    if note_in.name is not None:
        note.name = note_in.name
    if note_in.blocks is not None:
        note.blocks = [block.model_dump() for block in note_in.blocks]
    db.commit()
    db.refresh(note)
    return note


def move_note(db: Session, note: models.Note, move_in: schemas.NoteMove) -> models.Note:
    """Move a note into a folder (or out of one, unsorted), at position among that folder's notes (None appends).
    Moved by hand, it stays there: automatic filing leaves it alone until asked to sort it again."""
    _require_folder(db, move_in.folder_id)
    note.filed_by_hand = True
    siblings = [item for item in _folder_notes(db, move_in.folder_id) if item.id != note.id]
    position = len(siblings) if move_in.position is None else min(move_in.position, len(siblings))
    siblings.insert(position, note)
    note.folder_id = move_in.folder_id
    for index, item in enumerate(siblings):
        item.sort_order = index
    db.commit()
    db.refresh(note)
    return note


def _with_names(db: Session, text: str) -> str:
    """Replaces [[c:<id>]] links with the concepts' current names (links to missing concepts drop out)."""
    ids = {int(match) for match in CONCEPT_LINK.findall(text)}
    names = {concept.id: concept.name for concept in db.query(models.Concept).filter(models.Concept.id.in_(ids))} if ids else {}
    return CONCEPT_LINK.sub(lambda match: names.get(int(match.group(1)), ""), text)


def blocks_plain_text(db: Session, blocks: list[dict]) -> str:
    """An outline's bullets as plain text, with concept links shown by their current names."""
    return _with_names(db, "\n".join(block.get("text", "") for block in blocks or []))


def plain_text(db: Session, note: models.Note) -> str:
    """The note's bullets as searchable text, with concept links shown by their current names."""
    return blocks_plain_text(db, note.blocks)


MENTION_LIMIT = 100


def concept_mentions(db: Session, concept_id: int) -> schemas.ConceptMentions | None:
    """Every note bullet that links the concept and every flowchart step that uses it: the concept's backlinks."""
    concept = db.query(models.Concept).filter(models.Concept.id == concept_id).first()
    if concept is None:
        return None
    token = f"[[c:{concept_id}]]"
    notes = []
    for note in db.query(models.Note).order_by(models.Note.name, models.Note.id):
        for block in note.blocks or []:
            if token in block.get("text", ""):
                notes.append(schemas.NoteMention(note_id=note.id, note_name=note.name, block_id=block["id"], text=_with_names(db, block["text"])))
    from .concept_service import parse_relation

    # Other concepts' pages that cite it. Relationship bullets are left out: they show as relationships instead.
    pages = []
    for other in db.query(models.Concept).filter(models.Concept.id != concept_id).order_by(models.Concept.name, models.Concept.id):
        for block in other.blocks or []:
            if token in block.get("text", "") and parse_relation(block["text"]) is None:
                pages.append(schemas.ConceptPageMention(concept_id=other.id, concept_name=other.name, block_id=block["id"], text=_with_names(db, block["text"])))
    steps = (
        db.query(models.FlowNode, models.Flowchart)
        .join(models.Flowchart, models.Flowchart.id == models.FlowNode.flowchart_id)
        .filter(models.FlowNode.concept_id == concept_id)
        .order_by(models.Flowchart.name, models.FlowNode.label, models.FlowNode.id)
        .all()
    )
    return schemas.ConceptMentions(
        concept_id=concept_id,
        notes=notes[:MENTION_LIMIT],
        pages=pages[:MENTION_LIMIT],
        steps=[
            schemas.StepMention(node_id=node.id, flowchart_id=chart.id, flowchart_name=chart.name, label=node.label)
            for node, chart in steps[:MENTION_LIMIT]
        ],
    )
