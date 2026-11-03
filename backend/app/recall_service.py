"""Optional memory recall for flowchart steps.

Looking at a step resets how long ago it was seen; testing it also changes how long it is expected to stay
remembered (its interval). A step is "due" once more than one interval has passed since it was last seen, and a
flowchart is recommended for review once every one of its steps is due.
"""

from datetime import datetime, timedelta, timezone
from math import inf

from sqlalchemy.orm import Session

from . import models, schemas
from .scheduler import _as_aware, calculate_review_interval_days


VIEW_DEDUPE = timedelta(minutes=5)
HIDE_FRACTION = 0.3
MIN_HIDDEN = 1
MAX_HIDDEN = 8
TRIVIAL_NODE_TYPES = {"start", "end"}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _memory(db: Session, node: models.FlowNode) -> models.FlowNodeMemory:
    memory = db.query(models.FlowNodeMemory).filter(models.FlowNodeMemory.node_id == node.id).first()
    if memory is None:
        memory = models.FlowNodeMemory(node_id=node.id, review_interval_days=3, knew_count=0, missed_count=0)
        db.add(memory)
    return memory


def _memories(db: Session, node_ids: list[int]) -> dict[int, models.FlowNodeMemory]:
    if not node_ids:
        return {}
    rows = db.query(models.FlowNodeMemory).filter(models.FlowNodeMemory.node_id.in_(node_ids)).all()
    return {row.node_id: row for row in rows}


def last_seen(memory: models.FlowNodeMemory | None) -> datetime | None:
    if memory is None:
        return None
    seen = [_as_aware(value) for value in (memory.last_viewed_at, memory.last_tested_at) if value is not None]
    return max(seen) if seen else None


def fadedness(memory: models.FlowNodeMemory | None, now: datetime) -> float:
    """How many intervals have passed since the step was last seen. Never seen is infinitely faded."""
    seen = last_seen(memory)
    if seen is None:
        return inf
    elapsed_days = max(0.0, (_as_aware(now) - seen).total_seconds() / 86_400)
    return elapsed_days / max(1, memory.review_interval_days)


def record_views(db: Session, node_ids: list[int], now: datetime | None = None) -> None:
    now = now or utc_now()
    nodes = db.query(models.FlowNode).filter(models.FlowNode.id.in_(set(node_ids))).all()
    for node in nodes:
        memory = _memory(db, node)
        if memory.last_viewed_at is not None and _as_aware(now) - _as_aware(memory.last_viewed_at) < VIEW_DEDUPE:
            continue
        memory.last_viewed_at = now
        db.add(models.FlowNodeMemoryEvent(node_id=node.id, flowchart_id=node.flowchart_id, kind="view", occurred_at=now))
    db.commit()


def record_result(db: Session, node_id: int, knew: bool, now: datetime | None = None) -> models.FlowNodeMemory:
    now = now or utc_now()
    node = db.query(models.FlowNode).filter(models.FlowNode.id == node_id).first()
    if node is None:
        raise ValueError("node_id does not exist")

    memory = _memory(db, node)
    if knew:
        memory.knew_count = (memory.knew_count or 0) + 1
    else:
        memory.missed_count = (memory.missed_count or 0) + 1
    attempts = memory.knew_count + memory.missed_count
    # Knew / didn't know map onto the existing scheduler's GOOD / AGAIN, so recall uses the same interval math.
    memory.review_interval_days = calculate_review_interval_days(
        memory.review_interval_days or 3,
        "GOOD" if knew else "AGAIN",
        memory.knew_count / attempts,
    )
    memory.last_tested_at = now
    db.add(
        models.FlowNodeMemoryEvent(
            node_id=node.id, flowchart_id=node.flowchart_id, kind="knew" if knew else "missed", occurred_at=now
        )
    )
    db.commit()
    db.refresh(memory)
    return memory


def recall_plan(db: Session, flowchart_id: int, now: datetime | None = None) -> schemas.RecallPlan | None:
    now = now or utc_now()
    flowchart = db.query(models.Flowchart).filter(models.Flowchart.id == flowchart_id).first()
    if flowchart is None:
        return None

    nodes = db.query(models.FlowNode).filter(models.FlowNode.flowchart_id == flowchart_id).order_by(models.FlowNode.id).all()
    memories = _memories(db, [node.id for node in nodes])
    faded = {node.id: fadedness(memories.get(node.id), now) for node in nodes}

    candidates = [node for node in nodes if node.node_type not in TRIVIAL_NODE_TYPES] or nodes
    count = min(len(candidates), max(MIN_HIDDEN, min(MAX_HIDDEN, round(len(candidates) * HIDE_FRACTION))))
    ranked = sorted(candidates, key=lambda node: (-faded[node.id], node.id))

    return schemas.RecallPlan(
        flowchart_id=flowchart_id,
        hidden_node_ids=[node.id for node in ranked[:count]],
        nodes=[
            schemas.RecallNodeState(node_id=node.id, last_seen_at=last_seen(memories.get(node.id)), due=faded[node.id] >= 1)
            for node in nodes
        ],
    )


def review_need(memory: models.FlowNodeMemory | None, now: datetime) -> float:
    """0 = seen just now, 0.5 = one interval ago (due), approaching 1 = long forgotten. Never seen counts as 1."""
    return 1 - 2 ** -fadedness(memory, now)


def _flowchart(db: Session, flowchart_id: int) -> models.Flowchart:
    flowchart = db.query(models.Flowchart).filter(models.Flowchart.id == flowchart_id).first()
    if flowchart is None:
        raise ValueError("Flowchart not found")
    return flowchart


def add_flowchart(db: Session, flowchart_id: int, now: datetime | None = None) -> None:
    """Put a flowchart in the recall list. Adding one that is already there changes nothing."""
    _flowchart(db, flowchart_id)
    if db.query(models.RecallFlowchart).filter(models.RecallFlowchart.flowchart_id == flowchart_id).first() is None:
        db.add(models.RecallFlowchart(flowchart_id=flowchart_id, added_at=now or utc_now()))
        db.commit()


def remove_flowchart(db: Session, flowchart_id: int) -> None:
    """Take a flowchart out of the recall list. Its view and test history is kept, so adding it back restores it."""
    db.query(models.RecallFlowchart).filter(models.RecallFlowchart.flowchart_id == flowchart_id).delete()
    db.commit()


def tracked_flowcharts(db: Session) -> list[models.Flowchart]:
    """The flowcharts the user put in the recall list. Trashed ones drop out (and return when restored)."""
    return (
        db.query(models.Flowchart)
        .join(models.RecallFlowchart, models.RecallFlowchart.flowchart_id == models.Flowchart.id)
        .order_by(models.Flowchart.id)
        .all()
    )


def review_list(db: Session, now: datetime | None = None) -> list[schemas.RecallReviewItem]:
    """Every flowchart in the recall list, most in need of review first, whether or not it is due yet.

    A flowchart's need is the average of its steps' needs. It is "due" (and recommended) once it has been seen and
    every one of its steps has gone a full interval without being looked at. Nothing appears until it is added.
    """
    now = now or utc_now()
    flowcharts = {item.id: item for item in tracked_flowcharts(db)}
    if not flowcharts:
        return []
    nodes = db.query(models.FlowNode).filter(models.FlowNode.flowchart_id.in_(flowcharts)).all()
    memories = _memories(db, [node.id for node in nodes])
    by_flowchart: dict[int, list[models.FlowNode]] = {flowchart_id: [] for flowchart_id in flowcharts}
    for node in nodes:
        by_flowchart[node.flowchart_id].append(node)

    concept_ids = {node.concept_id for node in nodes if node.concept_id is not None}
    concepts = {item.id: item for item in db.query(models.Concept).filter(models.Concept.id.in_(concept_ids)).all()} if concept_ids else {}

    items = []
    for flowchart_id, members in by_flowchart.items():
        seen = [value for value in (last_seen(memories.get(node.id)) for node in members) if value is not None]
        due_steps = sum(1 for node in members if fadedness(memories.get(node.id), now) >= 1)
        linked: dict[int, models.Concept] = {}
        for node in members:
            if node.concept_id in concepts:
                linked.setdefault(node.concept_id, concepts[node.concept_id])
        items.append(
            schemas.RecallReviewItem(
                flowchart_id=flowchart_id,
                name=flowcharts[flowchart_id].name,
                # A flowchart without steps has nothing to forget yet.
                need=round(sum(review_need(memories.get(node.id), now) for node in members) / len(members), 4) if members else 0.0,
                due=bool(seen) and due_steps == len(members),
                due_steps=due_steps,
                seen_steps=len(seen),
                total_steps=len(members),
                last_seen_at=max(seen) if seen else None,
                concepts=[schemas.RecallConcept(id=item.id, name=item.name) for item in linked.values()],
            )
        )
    # Ties (e.g. several never-opened flowcharts) fall back to the longest-unseen, then the oldest flowchart.
    oldest = datetime.min.replace(tzinfo=timezone.utc)
    items.sort(key=lambda item: (-item.need, item.last_seen_at or oldest, item.flowchart_id))
    return items


def recommendations(db: Session, now: datetime | None = None) -> list[schemas.RecallRecommendation]:
    """Flowcharts seen at least once whose every step has gone a full interval without being looked at."""
    due = [item for item in review_list(db, now) if item.due]
    due.sort(key=lambda item: (item.last_seen_at, item.flowchart_id))
    return [
        schemas.RecallRecommendation(flowchart_id=item.flowchart_id, name=item.name, last_seen_at=item.last_seen_at, concepts=item.concepts)
        for item in due
    ]
