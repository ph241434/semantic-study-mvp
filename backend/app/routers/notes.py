from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from .. import note_service as service
from .. import schemas
from ..database import get_db
from ..workspace_service import WorkspaceRoute, trash


router = APIRouter(tags=["notes"], route_class=WorkspaceRoute)


# Notes start in the Journal; they are filed into Files by the concepts they share (and stay in the Journal too).
JOURNAL_ONLY = "Notes start in the Journal"


def _note_or_404(db: Session, note_id: int):
    note = service.get_note(db, note_id)
    if note is None:
        raise HTTPException(status_code=404, detail="Note not found")
    return note


@router.get("/notes", response_model=list[schemas.NoteRead])
def get_notes(
    offset: int = Query(default=0, ge=0),
    limit: int | None = Query(default=None, ge=1, le=500),
    files: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    """Every note, or (with limit) one page of the Journal, newest first, for loading it as you scroll; with files,
    the notes Files shows (filed in a folder, or unsorted but citing a concept)."""
    if files:
        from ..note_filing import in_files

        return in_files(db)
    if limit is None:
        return service.list_notes(db)
    from ..promote_service import journal

    return journal(db)[offset:offset + limit]


@router.post("/notes", response_model=schemas.NoteDetail, status_code=status.HTTP_201_CREATED)
def post_note(note_in: schemas.NoteCreate, db: Session = Depends(get_db)):
    if note_in.folder_id is not None:
        raise HTTPException(status_code=400, detail=JOURNAL_ONLY)
    try:
        return service.create_note(db, note_in)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/notes/{note_id}", response_model=schemas.NoteDetail)
def get_note(note_id: int, db: Session = Depends(get_db)):
    return _note_or_404(db, note_id)


@router.patch("/notes/{note_id}", response_model=schemas.NoteDetail)
def patch_note(note_id: int, note_in: schemas.NoteUpdate, db: Session = Depends(get_db)):
    return service.update_note(db, _note_or_404(db, note_id), note_in)


@router.post("/notes/{note_id}/place", response_model=schemas.NotePlaced)
def place_note(note_id: int, again: bool = Query(default=False), db: Session = Depends(get_db)):
    """Files a note by the concepts it shares with a folder (when you leave it). again: sort a note that was put
    somewhere by hand automatically from now on."""
    from ..note_filing import place_note as place

    note = _note_or_404(db, note_id)
    if again:
        note.filed_by_hand = False
    notice = place(db, note)
    db.commit()
    db.refresh(note)
    return schemas.NotePlaced(note=note, folder_name=note.folder.name if note.folder is not None else None, notice=notice)


@router.post("/notes/{note_id}/move", response_model=schemas.NoteRead)
def move_note(note_id: int, move_in: schemas.NoteMove, db: Session = Depends(get_db)):
    try:
        return service.move_note(db, _note_or_404(db, note_id), move_in)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/concepts/{concept_id}/mentions", response_model=schemas.ConceptMentions)
def get_concept_mentions(concept_id: int, db: Session = Depends(get_db)):
    mentions = service.concept_mentions(db, concept_id)
    if mentions is None:
        raise HTTPException(status_code=404, detail="Concept not found")
    return mentions


@router.delete("/notes/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_note(note_id: int, db: Session = Depends(get_db)):
    trash(db, "note", note_id)
