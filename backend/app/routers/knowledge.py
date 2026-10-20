from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from .. import crud, schemas
from ..database import get_db
from ..workspace_service import WorkspaceRoute, trash


router = APIRouter(prefix="/knowledge", tags=["knowledge"], route_class=WorkspaceRoute)


@router.get("", response_model=list[schemas.KnowledgeEntryRead])
def get_knowledge_entries(db: Session = Depends(get_db)):
    return crud.list_knowledge_entries(db)


@router.post("", response_model=schemas.KnowledgeEntryRead, status_code=status.HTTP_201_CREATED)
def post_knowledge_entry(entry_in: schemas.KnowledgeEntryCreate, db: Session = Depends(get_db)):
    try:
        return crud.create_knowledge_entry(db, entry_in)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{entry_id}/move", response_model=list[schemas.KnowledgeEntryRead])
def move_knowledge_entry(entry_id: int, move_in: schemas.KnowledgeEntryMove, db: Session = Depends(get_db)):
    entry = crud.get_knowledge_entry(db, entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Folder not found")
    try:
        return crud.move_knowledge_entry(db, entry, move_in)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/{entry_id}", response_model=schemas.KnowledgeEntryRead)
def rename_folder(entry_id: int, payload: schemas.KnowledgeEntryRename, db: Session = Depends(get_db)):
    entry = crud.get_knowledge_entry(db, entry_id)
    if entry is None:
        raise HTTPException(404, "Folder not found")
    if entry.entry_type != "folder":
        raise HTTPException(400, "Concept files are read-only here")
    entry.name = payload.name
    db.commit()
    db.refresh(entry)
    return entry


@router.delete("/{entry_id}", status_code=204)
def trash_folder(entry_id: int, db: Session = Depends(get_db)):
    trash(db, "folder", entry_id)
