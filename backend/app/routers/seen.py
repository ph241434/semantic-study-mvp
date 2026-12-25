from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from .. import promote_service, schemas
from ..database import get_db


# Not a WorkspaceRoute: opening something is not an edit and has no place in undo history.
router = APIRouter(tags=["seen"])


@router.post("/seen", status_code=204)
def post_seen(payload: schemas.Seen, db: Session = Depends(get_db)):
    promote_service.mark_seen(db, payload.kind, payload.id)
