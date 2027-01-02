"""What the recall dashboard shows: how the reviews of concepts have gone, and what is due.

Counted from the log of reviews (ConceptAnswerReview), by the days on this computer's calendar. Concepts in Trash are
left out, and come back with their history when restored.
"""

from datetime import datetime, time, timedelta, timezone

from sqlalchemy.orm import Session

from . import models, schemas
from .recall_service import _as_aware, _chosen, _key, next_due, page_answers, utc_now


# Up to a month is shown by the day, anything longer by the week.
DAILY_UP_TO = 31
SOON = timedelta(days=7)


def _add(counts: schemas.RecallGrades, grade: str) -> None:
    setattr(counts, grade.lower(), getattr(counts, grade.lower()) + 1)


def _reviews(counts: schemas.RecallGrades) -> int:
    return counts.again + counts.hard + counts.good + counts.easy


def _hardest_first(item: schemas.RecallConceptReport) -> tuple:
    """Least often remembered, then most often missed. Ones not reviewed in these days go after them, by name."""
    reviews = _reviews(item)
    return (not reviews, 1 - item.again / reviews if reviews else 0, -item.again, -item.hard, item.name.casefold())


def recall_dashboard(db: Session, days: int = 30, now: datetime | None = None) -> schemas.RecallDashboard:
    today = _as_aware(now or utc_now()).astimezone().date()
    step = 1 if days <= DAILY_UP_TO else 7
    days = -(-days // step) * step  # whole weeks
    first = today - timedelta(days=days - 1)
    periods = [
        schemas.RecallPeriod(start=first + timedelta(days=at), end=first + timedelta(days=at + step - 1))
        for at in range(0, days, step)
    ]

    vault_names = _chosen(db)
    memories: dict[int, dict[str, models.ConceptAnswerMemory]] = {}
    for row in db.query(models.ConceptAnswerMemory):
        memories.setdefault(row.concept_id, {})[row.attribute] = row

    due_answers = due_soon = 0
    concepts: dict[int, schemas.RecallConceptReport] = {}
    names: dict[str, str] = {}  # as they are written on a page, for the ones still in use
    for concept in db.query(models.Concept):
        known = memories.get(concept.id, {})
        asked = [name for name, _lines in page_answers(concept.blocks, vault_names)]
        for name in asked:
            names.setdefault(_key(name), name)
        dates = [next_due(concept, known.get(_key(name))) for name in asked]
        due = sum(1 for day in dates if day <= today)
        due_answers += due
        due_soon += sum(1 for day in dates if today < day <= today + SOON)
        concepts[concept.id] = schemas.RecallConceptReport(
            concept_id=concept.id, name=concept.name, total=len(asked), due=due, next_due=min(dates, default=None),
            last_reviewed_at=max((_as_aware(row.last_tested_at) for row in known.values()), default=None),
        )

    totals = schemas.RecallGrades()
    attributes: dict[str, schemas.RecallAttributeReport] = {}
    reviewed_today = 0
    since = datetime.combine(first, time.min).astimezone(timezone.utc)
    for review in db.query(models.ConceptAnswerReview).filter(models.ConceptAnswerReview.reviewed_at >= since):
        concept = concepts.get(review.concept_id)
        day = _as_aware(review.reviewed_at).astimezone().date()
        if concept is None or not first <= day <= today:  # another notebook's, or in Trash
            continue
        attribute = attributes.setdefault(review.attribute, schemas.RecallAttributeReport(attribute=names.get(review.attribute, review.attribute)))
        for counts in (totals, periods[(day - first).days // step], attribute, concept):
            _add(counts, review.grade)
        reviewed_today += day == today

    return schemas.RecallDashboard(
        days=days, due_answers=due_answers, due_concepts=sum(1 for item in concepts.values() if item.due), due_soon=due_soon,
        reviewed_today=reviewed_today, totals=totals, periods=periods,
        attributes=sorted(attributes.values(), key=lambda item: (-_reviews(item), item.attribute.casefold())),
        concepts=sorted((item for item in concepts.values() if item.total or _reviews(item)), key=_hardest_first),
    )
