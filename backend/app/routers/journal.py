from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from .. import promote_service as service
from .. import schemas
from ..database import get_db
from ..workspace_service import WorkspaceRoute, current_request


router = APIRouter(tags=["journal"], route_class=WorkspaceRoute)


def _label(text: str) -> None:
    request = current_request.get()
    if request is not None:
        request.state.workspace_label = text


@router.get("/journal", response_model=list[schemas.NoteRead])
def get_journal(db: Session = Depends(get_db)):
    return service.journal(db)


@router.post("/journal/today", response_model=schemas.NoteDetail)
def post_today(payload: schemas.JournalToday, db: Session = Depends(get_db)):
    _label("Start daily note")
    return service.today_note(db, payload.date, payload.name)


@router.get("/notes/{note_id}/blocks/{block_id}/suggestion", response_model=schemas.PromoteSuggestion)
def get_suggestion(note_id: int, block_id: str, db: Session = Depends(get_db)):
    note = _note_or_404(db, note_id)
    try:
        return service.suggestion(db, note, block_id)
    except service.PromoteError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/notes/{note_id}/promote", response_model=schemas.PromoteResult)
def post_promote(note_id: int, payload: schemas.PromoteRequest, db: Session = Depends(get_db)):
    note = _note_or_404(db, note_id)
    _label({"concept": "Promote to concept", "note": "Promote to note", "concept_addition": "Add to concept", "flowchart": "Promote to flowchart"}[payload.kind])
    try:
        return service.promote(db, note, payload)
    except service.PromoteConflict as exc:
        raise HTTPException(status_code=409, detail={"message": str(exc), "concept_id": exc.concept_id}) from exc
    except service.PromoteError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/origins/{kind}/{item_id}", response_model=schemas.PromotionOrigin | None)
def get_origin(kind: str, item_id: int, db: Session = Depends(get_db)):
    return service.origin(db, kind, item_id)


def _note_or_404(db: Session, note_id: int):
    from .. import models

    note = db.query(models.Note).filter(models.Note.id == note_id).first()
    if note is None:
        raise HTTPException(status_code=404, detail="Note not found")
    return note
