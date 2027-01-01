"""Outline notes: sidebar files that sit in folders next to flowcharts.

Writes go through WorkspaceRoute (see routers/notes.py), so every change is one undoable action and trashing a note
uses the shared Trash.
"""

import re

from fastapi import HTTPException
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


def require_base(current: list[dict] | None, incoming: list[dict], base: str | None) -> None:
    """Refuses an outline edited from a version that isn't the current one, so it can't silently replace changes made
    elsewhere. (Sending again what is already saved is fine: the answer to the first try may have been lost.)"""
    if base is not None and base != models.page_version(current) and incoming != (current or []):
        raise HTTPException(409, {"message": "This was changed somewhere else since you opened it.", "code": "changed_elsewhere"})


def update_note(db: Session, note: models.Note, note_in: schemas.NoteUpdate) -> models.Note:
    if note_in.name is not None:
        note.name = note_in.name
    if note_in.blocks is not None:
        blocks = [block.model_dump() for block in note_in.blocks]
        require_base(note.blocks, blocks, note_in.base)
        note.blocks = blocks
        # A /flowchart block in the note builds its flowchart.
        from .flowchart_text import sync_note_flowcharts

        db.flush()
        sync_note_flowcharts(db, note)
    db.commit()
    db.refresh(note)
    return note


def move_note(db: Session, note: models.Note, move_in: schemas.NoteMove) -> models.Note:
    """Move a note to a position among the Journal's notes (None appends). Notes don't go into folders."""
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

    def under(blocks: list[dict], index: int) -> list[tuple[int, str]]:
        """The lines written under blocks[index] (up to a dozen), each with its depth below it."""
        depth = blocks[index].get("depth", 0)
        found = []
        for later in blocks[index + 1:]:
            if later.get("depth", 0) <= depth or len(found) == 12:
                break
            if later.get("text", "").strip():
                found.append((later.get("depth", 0) - depth, _with_names(db, later["text"])))
        return found

    from .flowchart_text import flowchart_name

    # Flowcharts written as text, by where they're written: (owner, owner id, /flowchart line) -> flowchart id.
    charts: dict[tuple[str, int, str], int] = {}
    for chart in db.query(models.Flowchart).filter((models.Flowchart.note_id.isnot(None)) | (models.Flowchart.concept_id.isnot(None))):
        owner = ("note", chart.note_id) if chart.note_id is not None else ("concept", chart.concept_id)
        charts[(owner[0], owner[1], chart.source_block_id)] = chart.id
    flowcharts: list[schemas.FlowchartMention] = []

    def in_flowchart(owner: str, owner_id: int, owner_name: str, blocks: list[dict]) -> set[int]:
        """The lines of this note or page that belong to a /flowchart block citing the concept (which is listed once,
        as that flowchart) — so they aren't listed again as lines of their own."""
        covered: set[int] = set()
        for index, block in enumerate(blocks):
            name = flowchart_name(block.get("text", ""))
            if name is None:
                continue
            depth, end = block.get("depth", 0), index + 1
            while end < len(blocks) and blocks[end].get("depth", 0) > depth:
                end += 1
            if not any(token in item.get("text", "") for item in blocks[index:end]):
                continue
            covered.update(range(index, end))
            lines = [(0, f"/flowchart {name}")] + [
                (item.get("depth", 0) - depth, _with_names(db, item["text"])) for item in blocks[index + 1:end] if item.get("text", "").strip()
            ]
            flowcharts.append(schemas.FlowchartMention(
                flowchart_id=charts.get((owner, owner_id, block["id"])), name=name, owner=owner, owner_id=owner_id, owner_name=owner_name,
                block_id=block["id"], lines=lines,
            ))
        return covered

    notes = []
    for note in db.query(models.Note).order_by(models.Note.name, models.Note.id):
        blocks = note.blocks or []
        covered = in_flowchart("note", note.id, note.name, blocks)
        for index, block in enumerate(blocks):
            if token in block.get("text", "") and index not in covered:
                notes.append(schemas.NoteMention(note_id=note.id, note_name=note.name, block_id=block["id"], text=_with_names(db, block["text"]), under=under(blocks, index)))
    from .concept_service import parse_relation

    # Other concepts' pages that cite it. Relationship bullets are left out: they show as relationships instead.
    pages = []
    for other in db.query(models.Concept).order_by(models.Concept.name, models.Concept.id):
        blocks = other.blocks or []
        covered = in_flowchart("concept", other.id, other.name, blocks)
        if other.id == concept_id:
            continue  # its own flowcharts count; its own lines don't
        for index, block in enumerate(blocks):
            if token in block.get("text", "") and parse_relation(block["text"]) is None and index not in covered:
                pages.append(schemas.ConceptPageMention(concept_id=other.id, concept_name=other.name, block_id=block["id"], text=_with_names(db, block["text"]), under=under(blocks, index)))
    steps = (
        db.query(models.FlowNode, models.Flowchart)
        .join(models.Flowchart, models.Flowchart.id == models.FlowNode.flowchart_id)
        .filter(models.FlowNode.concept_id == concept_id)
        # A flowchart written as text is listed as itself (above), not step by step.
        .filter(models.Flowchart.concept_id.is_(None), models.Flowchart.note_id.is_(None))
        .order_by(models.Flowchart.name, models.FlowNode.label, models.FlowNode.id)
        .all()
    )
    return schemas.ConceptMentions(
        concept_id=concept_id,
        notes=notes[:MENTION_LIMIT],
        pages=pages[:MENTION_LIMIT],
        flowcharts=flowcharts[:MENTION_LIMIT],
        steps=[
            schemas.StepMention(node_id=node.id, flowchart_id=chart.id, flowchart_name=chart.name, label=node.label)
            for node, chart in steps[:MENTION_LIMIT]
        ],
    )
