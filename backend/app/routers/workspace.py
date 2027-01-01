from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..database import get_db
from .. import concept_service, models, schemas, workspace_service as service


router = APIRouter(prefix="/workspace", tags=["workspace"], route_class=service.WorkspaceRoute)


@router.get("/search")
def workspace_search(q: str = Query(min_length=1, max_length=200), limit: int = Query(default=50, ge=1, le=100), db: Session = Depends(get_db)):
    return service.search(db, q, limit)


@router.get("/trash")
def workspace_trash(db: Session = Depends(get_db)):
    return service.trash_list(db)


def _label(text: str) -> None:
    request = service.current_request.get()
    if request is not None:
        request.state.workspace_label = text


@router.post("/concepts", response_model=schemas.ConceptRead, status_code=201)
def create_concept(payload: schemas.WorkspaceConceptCreate, db: Session = Depends(get_db)):
    _label("Create concept")
    try:
        concept = concept_service.create_concept(db, payload)
    except concept_service.ConceptConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    # A concept cited by a new name is filed by its connections: its relationship and what's cited near it.
    from .. import promote_service

    if payload.folder_name and payload.folder_name.strip():
        folder = promote_service.folder_by_name(db, payload.folder_name)
        promote_service.file_concept(db, concept, folder.id)
        placement = promote_service.Placement(folder_id=folder.id, folder_name=folder.name)
    else:
        placement = promote_service.place_concept(db, concept, set(payload.near))
    request = service.current_request.get()
    if request is not None:
        request.state.workspace_notice = placement.notice or f"Created “{concept.name}” in {placement.folder_name}"
    return concept


@router.patch("/concepts/{concept_id}", response_model=schemas.ConceptRead)
def update_concept(concept_id: int, payload: schemas.WorkspaceConceptUpdate, db: Session = Depends(get_db)):
    concept = db.query(models.Concept).filter_by(id=concept_id).first()
    if concept is None:
        raise HTTPException(404, "Concept not found")
    _label("Edit concept" if payload.blocks is not None or payload.concept_type is not None else "Rename concept")
    try:
        return concept_service.update_concept(db, concept, payload)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "A concept with that name already exists") from exc


@router.post("/concepts/{concept_id}/move", response_model=schemas.KnowledgeEntryRead)
def move_concept_file(concept_id: int, payload: schemas.WorkspaceConceptMove, db: Session = Depends(get_db)):
    return service.move_concept_file(db, concept_id, payload.folder_id, payload.entry_id)


@router.delete("/concepts/{concept_id}", status_code=204)
def trash_concept(concept_id: int, db: Session = Depends(get_db)):
    service.trash(db, "concept", concept_id)


@router.post("/trash/{batch_id}/restore")
def restore_trash(batch_id: int, db: Session = Depends(get_db)):
    return service.restore(db, batch_id)


@router.post("/history/{action_id}/undo")
def undo_action(action_id: int, db: Session = Depends(get_db)):
    try:
        return service.replay(db, action_id, False)
    except Exception:
        db.rollback()
        raise


@router.post("/history/{action_id}/redo")
def redo_action(action_id: int, db: Session = Depends(get_db)):
    try:
        return service.replay(db, action_id, True)
    except Exception:
        db.rollback()
        raise
