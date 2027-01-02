"""Optional memory recall, for flowchart steps and for what concept pages say.

Looking at a step resets how long ago it was seen; testing it also changes how long it is expected to stay
remembered (its interval). A step is "due" once more than one interval has passed since it was last seen, and a
flowchart is recommended for review once every one of its steps is due.

A concept is asked about by the attributes the notebook's owner chose for recall (Settings): "runtime" on its page is
the question, what's written there the answer. Each answer is graded Again, Hard, Good or Easy and has its own interval,
in whole days. Every grade is also logged, which is what recall_report.py counts.
"""

from datetime import date, datetime, timedelta, timezone
from math import inf

from sqlalchemy.orm import Session

from . import models, schemas
from .concept_service import flowchart_name, parse_attribute
from .database import current_vault
from .scheduler import _as_aware, calculate_review_interval_days


VIEW_DEDUPE = timedelta(minutes=5)
HIDE_FRACTION = 0.3
MIN_HIDDEN = 1
MAX_HIDDEN = 8
TRIVIAL_NODE_TYPES = {"start", "end"}
GRADES = ("AGAIN", "HARD", "GOOD", "EASY")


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


# --- concepts: what their pages say under the attributes chosen for recall ----------------------------------------------


def _key(attribute: str) -> str:
    return " ".join(attribute.replace("_", " ").split()).casefold()


def page_answers(blocks: list[dict], chosen: set[str]) -> list[tuple[str, list[tuple[int, str]]]]:
    """(name, [(depth, line)]) for each chosen attribute with something written in it, in the page's order.

    An answer is what follows the name plus the ordinary lines indented under it; the same attribute written twice is
    one answer. Attributes and flowcharts under it are their own things, so they aren't part of it.
    """
    found: dict[str, tuple[str, list[tuple[int, str]]]] = {}
    # The attributes and flowcharts the current line is indented under: (depth, its answer or None, is a flowchart).
    above: list[tuple[int, list[tuple[int, str]] | None, bool]] = []
    for item in blocks or []:
        depth, line = item.get("depth", 0), item.get("text", "") or ""
        while above and depth <= above[-1][0]:
            above.pop()
        if above and above[-1][2]:
            continue
        attribute = parse_attribute(line)
        if flowchart_name(line) is not None:
            above.append((depth, None, True))
        elif attribute:
            name, value = attribute
            answer = found.setdefault(_key(name), (name.replace("_", " "), []))[1] if _key(name) in chosen else None
            if answer is not None and value:
                answer.append((0, value))
            above.append((depth, answer, False))
        elif above and above[-1][1] is not None and line.strip():
            above[-1][1].append((depth - above[-1][0], line))
    return [(name, answer) for name, answer in found.values() if answer]


def _chosen(db: Session) -> set[str]:
    vault = db.get(models.Vault, current_vault.get())
    return {_key(name) for name in (vault.recall_attributes or [])} if vault else set()


def _days_since(then: datetime, now: datetime) -> int:
    """Whole days on this computer's calendar: something tested yesterday evening is a day old this morning."""
    return (_as_aware(now).astimezone().date() - _as_aware(then).astimezone().date()).days


def _early(memory: models.ConceptAnswerMemory | None, now: datetime) -> bool:
    return memory is not None and memory.last_tested_at is not None and _days_since(memory.last_tested_at, now) < memory.review_interval_days


def next_interval(memory: models.ConceptAnswerMemory | None, grade: str, now: datetime) -> int:
    """Days until an answer given this grade now is asked again. Anything but Again counts as remembered."""
    knew, missed, current = (memory.knew_count, memory.missed_count, memory.review_interval_days) if memory else (0, 0, 1)
    # Remembered again before it was due says little about how long it lasts, so the interval stays as it is.
    if grade != "AGAIN" and _early(memory, now):
        return current
    return calculate_review_interval_days(current, grade, (knew + (grade != "AGAIN")) / (knew + missed + 1))


def grade_answer(memory: models.ConceptAnswerMemory, grade: str, now: datetime) -> models.ConceptAnswerReview:
    """Takes a grade into an answer's memory, and returns the log entry for it. Neither is saved here."""
    memory.review_interval_days = next_interval(memory, grade, now)
    if grade == "AGAIN":
        memory.missed_count += 1
    else:
        memory.knew_count += 1
    memory.last_tested_at = now
    return models.ConceptAnswerReview(
        concept_id=memory.concept_id, attribute=memory.attribute, grade=grade, interval_days=memory.review_interval_days, reviewed_at=now,
    )


def next_due(concept: models.Concept, memory: models.ConceptAnswerMemory | None) -> date:
    """The day (on this computer's calendar) an answer is asked about. Not the day the concept is written: there is
    nothing to recall yet."""
    since, days = (memory.last_tested_at, memory.review_interval_days) if memory else (concept.created_at, 1)
    return _as_aware(since).astimezone().date() + timedelta(days=days)


def _questions(concept: models.Concept, chosen: set[str], memories: dict[str, models.ConceptAnswerMemory], now: datetime) -> list[schemas.RecallQuestion]:
    questions = []
    for name, lines in page_answers(concept.blocks, chosen):
        memory = memories.get(_key(name))
        questions.append(schemas.RecallQuestion(
            attribute=name, lines=[schemas.RecallLine(depth=depth, text=text) for depth, text in lines],
            due=next_due(concept, memory) <= _as_aware(now).astimezone().date(), last_tested_at=memory.last_tested_at if memory else None,
            intervals={grade: next_interval(memory, grade, now) for grade in GRADES},
        ))
    return questions


def concept_recall(db: Session, concept_id: int, now: datetime | None = None) -> schemas.ConceptRecall | None:
    """What recall asks about one concept, with the answers its page gives now."""
    concept = db.query(models.Concept).filter(models.Concept.id == concept_id).first()
    if concept is None:
        return None
    memories = {row.attribute: row for row in db.query(models.ConceptAnswerMemory).filter(models.ConceptAnswerMemory.concept_id == concept_id)}
    return schemas.ConceptRecall(concept_id=concept.id, name=concept.name, questions=_questions(concept, _chosen(db), memories, now or utc_now()))


def concept_recall_list(db: Session, now: datetime | None = None) -> list[schemas.ConceptRecallItem]:
    """Every concept recall can ask about. First the ones with answers due: the longest overdue for their interval,
    then the ones never asked about, oldest first."""
    chosen = _chosen(db)
    if not chosen:
        return []
    now = now or utc_now()
    memories: dict[int, dict[str, models.ConceptAnswerMemory]] = {}
    for row in db.query(models.ConceptAnswerMemory):
        memories.setdefault(row.concept_id, {})[row.attribute] = row
    ranked = []
    for concept in db.query(models.Concept):
        known = memories.get(concept.id, {})
        questions = _questions(concept, chosen, known, now)
        if not questions:
            continue
        overdue = max((_days_since(known[_key(item.attribute)].last_tested_at, now) / known[_key(item.attribute)].review_interval_days
                       for item in questions if item.due and _key(item.attribute) in known), default=0)
        due = sum(1 for item in questions if item.due)
        item = schemas.ConceptRecallItem(concept_id=concept.id, name=concept.name, total=len(questions), due=due)
        ranked.append(((not due, -overdue, _as_aware(concept.created_at), concept.id), item))
    return [item for _rank, item in sorted(ranked, key=lambda pair: pair[0])]


def record_concept_result(db: Session, concept_id: int, attribute: str, grade: str, now: datetime | None = None) -> None:
    now = (now or utc_now()).astimezone(timezone.utc)
    asked = concept_recall(db, concept_id, now)
    key = _key(attribute)
    if asked is None or not any(_key(item.attribute) == key for item in asked.questions):
        raise ValueError("This concept has no answer to recall under that attribute")
    memory = db.query(models.ConceptAnswerMemory).filter_by(concept_id=concept_id, attribute=key).first()
    if memory is None:
        memory = models.ConceptAnswerMemory(concept_id=concept_id, attribute=key, last_tested_at=None, review_interval_days=1, knew_count=0, missed_count=0)
        db.add(memory)
    db.add(grade_answer(memory, grade, now))
    db.commit()
