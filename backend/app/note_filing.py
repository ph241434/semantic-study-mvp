"""Filing journal notes into Files by the concepts they share.

A note is about a subject when most of the concepts it cites live in the same folder, or in folders right under the
same one. It is filed there (the most specific such folder), and stays listed in the Journal by its date as well. When its concepts only sit in
the Inbox, they and the note get a top-level folder of their own, named after the most connected of them. When it
isn't clear (one concept, or concepts spread over unrelated folders), the note is left unsorted. A note moved by hand
stays where it was put until "Sort automatically" is chosen for it.
"""

from dataclasses import dataclass, field
from math import ceil

from sqlalchemy.orm import Session

from . import models
from .promote_service import INBOX, _append_order, _cited, _concept_files, _hub, file_concept

# The share of a note's concepts a folder must hold for the note to be filed there.
SURE = 0.6


@dataclass
class NotePlan:
    folder_id: int | None
    folder_name: str | None
    new_folder: bool = False
    # Concepts in the Inbox that move into the new (or existing) folder along with the note.
    members: list[int] = field(default_factory=list)


UNSORTED = NotePlan(None, None)


def cited_concepts(db: Session, note: models.Note) -> list[int]:
    """The live concepts a note links to, once each."""
    cited = _cited(note.blocks or [])
    if not cited:
        return []
    return sorted(row[0] for row in db.query(models.Concept.id).filter(models.Concept.id.in_(cited)))


def plan_note(db: Session, note: models.Note) -> NotePlan:
    """Where a note belongs by the concepts it cites, without changing anything."""
    cited = cited_concepts(db, note)
    if len(cited) < 2:
        return UNSORTED  # a single concept isn't enough to say what a note is about
    files = _concept_files(db)
    folders = {entry.id: entry for entry in db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.entry_type == "folder")}
    inbox_id = next((entry.id for entry in folders.values() if entry.parent_id is None and entry.name == INBOX), None)

    def chain(folder_id: int) -> list[int]:
        """The folder and every folder above it."""
        found: list[int] = []
        current: int | None = folder_id
        while current is not None and current in folders and current not in found:
            found.append(current)
            current = folders[current].parent_id
        return found

    cover: dict[int, int] = {}
    loose: list[int] = []
    for concept_id in cited:
        entry = files.get(concept_id)
        above = chain(entry.parent_id) if entry is not None and entry.parent_id is not None else []
        if not above or inbox_id in above:
            loose.append(concept_id)
            continue
        # A concept counts for its own folder and the one right above it: a folder further up (like "Courses" over
        # Graphs and Cryptography) is too broad to say what the note is about.
        for folder_id in above[:2]:
            cover[folder_id] = cover.get(folder_id, 0) + 1

    need = max(2, ceil(SURE * len(cited)))
    candidates = [folder_id for folder_id, count in cover.items() if count >= need]
    if candidates:
        # The most specific folder that still holds most of the note's concepts.
        best = max(candidates, key=lambda folder_id: (len(chain(folder_id)), cover[folder_id], -folder_id))
        return NotePlan(best, folders[best].name)
    if len(loose) >= need:
        hub = _hub(db, loose, -1, set(loose))
        name = db.query(models.Concept).filter(models.Concept.id == hub).one().name
        existing = next((entry for entry in folders.values() if entry.parent_id is None and entry.name == name and entry.id != inbox_id), None)
        return NotePlan(existing.id if existing else None, name, existing is None, loose)
    return UNSORTED


def place_note(db: Session, note: models.Note) -> str | None:
    """Files a note by its concepts (see plan_note), unless it was put somewhere by hand. Returns a notice when it
    moved into a folder, None otherwise."""
    if note.filed_by_hand:
        return None
    plan = plan_note(db, note)
    folder_id = plan.folder_id
    if plan.new_folder:
        folder = models.KnowledgeEntry(name=plan.folder_name, entry_type="folder", parent_id=None, sort_order=_append_order(db, None))
        db.add(folder)
        db.flush()
        folder_id = folder.id
    if folder_id is not None:
        for member in plan.members:
            concept = db.query(models.Concept).filter(models.Concept.id == member).first()
            if concept is not None:
                file_concept(db, concept, folder_id)
    if folder_id == note.folder_id:
        return None
    note.folder_id = folder_id
    note.sort_order = 1 + max(
        (row[0] for row in db.query(models.Note.sort_order).filter(models.Note.folder_id == folder_id, models.Note.id != note.id)),
        default=-1,
    ) if folder_id is not None else 0
    db.flush()
    return f"Filed “{note.name}” in {plan.folder_name} · Ctrl+Z to undo" if folder_id is not None else None


def place_all_notes(db: Session, engine=None) -> bool:
    """Files every note not put somewhere by hand, vault by vault (at startup, so notes written before this, or left
    without the app noticing, find their folders). Backs the database up before the first change."""
    from .database import current_vault

    backed_up = False
    vault_ids = [row[0] for row in db.query(models.Vault.id).order_by(models.Vault.id)] or [current_vault.get()]
    for vault_id in vault_ids:
        token = current_vault.set(vault_id)
        try:
            notes = db.query(models.Note).filter(models.Note.filed_by_hand.is_(False)).order_by(models.Note.id).all()
            changes = [(note, plan_note(db, note)) for note in notes]
            if not any(plan.folder_id != note.folder_id or plan.new_folder for note, plan in changes):
                continue
            if not backed_up and engine is not None:
                from .migrations import backup_database

                backup_database(engine, "note-filing")
            backed_up = True
            for note in notes:
                place_note(db, note)
            db.commit()
        finally:
            current_vault.reset(token)
    return backed_up


def in_files(db: Session) -> list[models.Note]:
    """The notes Files shows: those filed in a folder, and unsorted ones that link several concepts without a clear
    subject (the ones worth sorting). A note mentioning one concept, or none, is a journal entry: only in the Journal."""
    notes = db.query(models.Note).order_by(models.Note.sort_order, models.Note.id).all()
    return [note for note in notes if note.folder_id is not None or len(_cited(note.blocks or [])) >= 2]
