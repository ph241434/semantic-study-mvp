from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..database import get_db
from .. import workspace_service as service


router = APIRouter(prefix="/workspace", tags=["workspace"], route_class=service.WorkspaceRoute)


@router.get("/search")
def workspace_search(q: str = Query(min_length=1, max_length=200), limit: int = Query(default=50, ge=1, le=100), db: Session = Depends(get_db)):
    return service.search(db, q, limit)


@router.get("/trash")
def workspace_trash(db: Session = Depends(get_db)):
    return service.trash_list(db)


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
