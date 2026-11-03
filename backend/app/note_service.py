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
    """Move a note into a folder (or to the top level), at position among that folder's notes (None appends)."""
    _require_folder(db, move_in.folder_id)
    siblings = [item for item in _folder_notes(db, move_in.folder_id) if item.id != note.id]
    position = len(siblings) if move_in.position is None else min(move_in.position, len(siblings))
    siblings.insert(position, note)
    note.folder_id = move_in.folder_id
    for index, item in enumerate(siblings):
        item.sort_order = index
    db.commit()
    db.refresh(note)
    return note


def plain_text(db: Session, note: models.Note) -> str:
    """The note's bullets as searchable text, with concept links shown by their current names."""
    text = "\n".join(block.get("text", "") for block in note.blocks or [])
    ids = {int(match) for match in CONCEPT_LINK.findall(text)}
    names = {concept.id: concept.name for concept in db.query(models.Concept).filter(models.Concept.id.in_(ids))} if ids else {}
    return CONCEPT_LINK.sub(lambda match: names.get(int(match.group(1)), ""), text)
