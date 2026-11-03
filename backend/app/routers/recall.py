from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from .. import schemas
from ..database import get_db
from ..recall_service import (
    add_flowchart,
    recall_plan,
    recommendations,
    record_result,
    record_views,
    remove_flowchart,
    review_list,
)


router = APIRouter(prefix="/recall", tags=["recall"])


@router.post("/views", status_code=status.HTTP_204_NO_CONTENT)
def post_views(views_in: schemas.RecallViews, db: Session = Depends(get_db)):
    record_views(db, views_in.node_ids)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/flowcharts/{flowchart_id}", status_code=status.HTTP_204_NO_CONTENT)
def post_recall_flowchart(flowchart_id: int, db: Session = Depends(get_db)):
    try:
        add_flowchart(db, flowchart_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/flowcharts/{flowchart_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_recall_flowchart(flowchart_id: int, db: Session = Depends(get_db)):
    remove_flowchart(db, flowchart_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/flowcharts/{flowchart_id}/plan", response_model=schemas.RecallPlan)
def get_plan(flowchart_id: int, db: Session = Depends(get_db)):
    plan = recall_plan(db, flowchart_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="Flowchart not found")
    return plan


@router.post("/results", response_model=schemas.FlowNodeMemoryRead)
def post_result(result_in: schemas.RecallResult, db: Session = Depends(get_db)):
    try:
        return record_result(db, result_in.node_id, result_in.knew)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/recommendations", response_model=list[schemas.RecallRecommendation])
def get_recommendations(db: Session = Depends(get_db)):
    return recommendations(db)


@router.get("/review-list", response_model=list[schemas.RecallReviewItem])
def get_review_list(db: Session = Depends(get_db)):
    return review_list(db)
