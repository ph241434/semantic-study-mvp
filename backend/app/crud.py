from datetime import datetime, timezone

from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from . import models, schemas


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def list_concepts(db: Session) -> list[models.Concept]:
    return db.query(models.Concept).order_by(models.Concept.name.asc()).all()


def get_concept(db: Session, concept_id: int) -> models.Concept | None:
    return db.query(models.Concept).filter(models.Concept.id == concept_id).first()


def create_concept(db: Session, concept_in: schemas.ConceptCreate) -> models.Concept:
    from .concept_service import page_from_record

    concept = models.Concept(**concept_in.model_dump())
    concept.blocks = page_from_record(concept, [])
    db.add(concept)
    db.commit()
    db.refresh(concept)
    return concept


def update_concept(db: Session, concept: models.Concept, concept_in: schemas.ConceptUpdate) -> models.Concept:
    from .concept_service import set_description_bullet

    for key, value in concept_in.model_dump(exclude_unset=True).items():
        if key == "description":
            # The description is derived from the concept's page, so a description edit rewrites that bullet.
            set_description_bullet(db, concept, value or "")
        else:
            setattr(concept, key, value)
    concept.updated_at = utc_now()
    db.commit()
    db.refresh(concept)
    return concept


def delete_concept(db: Session, concept: models.Concept) -> None:
    db.query(models.GraphViewNode).filter(models.GraphViewNode.concept_id == concept.id).update(
        {"concept_id": None, "node_type": "note"}
    )
    # Flowchart nodes keep their own label, description and edges; they only lose the link to the deleted concept.
    db.query(models.FlowNode).filter(models.FlowNode.concept_id == concept.id).update({"concept_id": None})
    db.query(models.ConceptAnswerMemory).filter(models.ConceptAnswerMemory.concept_id == concept.id).delete()
    db.query(models.ConceptAnswerReview).filter(models.ConceptAnswerReview.concept_id == concept.id).delete()
    db.delete(concept)
    db.commit()


def search_concepts(db: Session, query: str, limit: int = 12) -> list[models.Concept]:
    term = f"%{query.strip()}%"
    return (
        db.query(models.Concept)
        .filter(or_(models.Concept.name.ilike(term), models.Concept.description.ilike(term)))
        .order_by(models.Concept.name.asc())
        .limit(limit)
        .all()
    )


def list_relationships(db: Session) -> list[models.Relationship]:
    return (
        db.query(models.Relationship)
        .options(joinedload(models.Relationship.source), joinedload(models.Relationship.target))
        .order_by(models.Relationship.created_at.desc())
        .all()
    )


def get_relationship(db: Session, relationship_id: int) -> models.Relationship | None:
    return (
        db.query(models.Relationship)
        .options(joinedload(models.Relationship.source), joinedload(models.Relationship.target))
        .filter(models.Relationship.id == relationship_id)
        .first()
    )


def create_relationship(db: Session, relationship_in: schemas.RelationshipCreate) -> models.Relationship:
    source = get_concept(db, relationship_in.source_concept_id)
    target = get_concept(db, relationship_in.target_concept_id)
    if source is None or target is None:
        raise ValueError("source_concept_id and target_concept_id must both exist")
    if source.id == target.id:
        raise ValueError("source and target concepts must be different")

    from .concept_service import add_relation_bullet

    relationship = models.Relationship(**relationship_in.model_dump())
    db.add(relationship)
    # Concept pages are the source of relationships, so the source concept's page gains the matching bullet.
    add_relation_bullet(source, relationship.relationship_type, target.id, relationship.description)
    db.commit()
    db.refresh(relationship)
    return get_relationship(db, relationship.id) or relationship


def update_relationship(
    db: Session,
    relationship: models.Relationship,
    relationship_in: schemas.RelationshipUpdate,
) -> models.Relationship:
    data = relationship_in.model_dump(exclude_unset=True)
    source_id = data.get("source_concept_id", relationship.source_concept_id)
    target_id = data.get("target_concept_id", relationship.target_concept_id)
    if source_id == target_id:
        raise ValueError("source and target concepts must be different")
    if get_concept(db, source_id) is None or get_concept(db, target_id) is None:
        raise ValueError("source_concept_id and target_concept_id must both exist")

    from .concept_service import add_relation_bullet, describe_relation_bullet, remove_relation_bullet

    before = (relationship.source_concept_id, relationship.relationship_type, relationship.target_concept_id)
    for key, value in data.items():
        setattr(relationship, key, value)
    after = (relationship.source_concept_id, relationship.relationship_type, relationship.target_concept_id)
    if before != after:
        old_source = get_concept(db, before[0])
        if old_source is not None:
            remove_relation_bullet(old_source, before[1], before[2])
        add_relation_bullet(get_concept(db, after[0]), after[1], after[2], relationship.description)
    elif "description" in data:
        describe_relation_bullet(get_concept(db, after[0]), after[1], after[2], relationship.description)
    relationship.updated_at = utc_now()
    db.commit()
    db.refresh(relationship)
    return get_relationship(db, relationship.id) or relationship


def delete_relationship(db: Session, relationship: models.Relationship) -> None:
    from .concept_service import remove_relation_bullet

    source = get_concept(db, relationship.source_concept_id)
    if source is not None:
        remove_relation_bullet(source, relationship.relationship_type, relationship.target_concept_id)
    db.delete(relationship)
    db.commit()


def list_knowledge_entries(db: Session) -> list[models.KnowledgeEntry]:
    return (
        db.query(models.KnowledgeEntry)
        .order_by(models.KnowledgeEntry.sort_order.asc(), models.KnowledgeEntry.id.asc())
        .all()
    )


def _require_parent_folder(db: Session, parent_id: int | None) -> None:
    """Mirrors flowchart_service._require_folder. Duplicated rather than imported: flowchart_service already
    imports crud, so crud importing flowchart_service back would create a circular import."""
    if parent_id is None:
        return
    entry = db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.id == parent_id).first()
    if entry is None:
        raise ValueError("parent_id does not exist")
    if entry.entry_type != "folder":
        raise ValueError("parent_id must refer to a folder")


def get_knowledge_entry(db: Session, entry_id: int) -> models.KnowledgeEntry | None:
    return db.query(models.KnowledgeEntry).filter(models.KnowledgeEntry.id == entry_id).first()


def _sibling_entries(db: Session, parent_id: int | None) -> list[models.KnowledgeEntry]:
    """Every entry (folders and concept files) directly under parent_id, in display order."""
    query = db.query(models.KnowledgeEntry)
    if parent_id is None:
        query = query.filter(models.KnowledgeEntry.parent_id.is_(None))
    else:
        query = query.filter(models.KnowledgeEntry.parent_id == parent_id)
    return query.order_by(models.KnowledgeEntry.sort_order.asc(), models.KnowledgeEntry.id.asc()).all()


def create_knowledge_entry(db: Session, entry_in: schemas.KnowledgeEntryCreate) -> models.KnowledgeEntry:
    _require_parent_folder(db, entry_in.parent_id)
    siblings = _sibling_entries(db, entry_in.parent_id)
    # Appended after its siblings, so a new folder never ties with (or jumps ahead of) an existing one.
    sort_order = max((sibling.sort_order for sibling in siblings), default=-1) + 1
    entry = models.KnowledgeEntry(**entry_in.model_dump(), sort_order=sort_order)
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return entry


def move_knowledge_entry(
    db: Session, entry: models.KnowledgeEntry, move_in: schemas.KnowledgeEntryMove
) -> list[models.KnowledgeEntry]:
    """Move a folder under another folder (or to the top level) and/or reorder it among its sibling folders.

    Everything is validated before anything is changed, and the move plus the renumbering of the destination's
    entries is one commit, so a rejected move leaves the database exactly as it was. Returns the destination's
    entries in their new order. Flowcharts and concept files inside the moved folder travel with it untouched.
    """
    if entry.entry_type != "folder":
        raise ValueError("Only folders can be moved")
    parent_id = move_in.parent_id
    if parent_id is not None:
        if parent_id == entry.id:
            raise ValueError("A folder cannot be moved into itself")
        _require_parent_folder(db, parent_id)
        parents = dict(db.query(models.KnowledgeEntry.id, models.KnowledgeEntry.parent_id).all())
        seen: set[int] = set()
        current = parents.get(parent_id)
        while current is not None and current not in seen:
            if current == entry.id:
                raise ValueError("A folder cannot be moved into one of its own subfolders")
            seen.add(current)
            current = parents.get(current)

    siblings = [sibling for sibling in _sibling_entries(db, parent_id) if sibling.id != entry.id]
    folder_slots = [index for index, sibling in enumerate(siblings) if sibling.entry_type == "folder"]
    if move_in.position is None or move_in.position >= len(folder_slots):
        insert_at = folder_slots[-1] + 1 if folder_slots else len(siblings)
    else:
        insert_at = folder_slots[move_in.position]
    siblings.insert(insert_at, entry)

    try:
        entry.parent_id = parent_id
        for index, sibling in enumerate(siblings):
            sibling.sort_order = index
        db.commit()
    except Exception:
        db.rollback()
        raise
    return siblings


def list_questions(db: Session) -> list[models.Question]:
    return db.query(models.Question).order_by(models.Question.created_at.desc()).all()


def get_question(db: Session, question_id: int) -> models.Question | None:
    return db.query(models.Question).filter(models.Question.id == question_id).first()


def create_question(db: Session, question_in: schemas.QuestionCreate) -> models.Question:
    if question_in.concept_id is not None and get_concept(db, question_in.concept_id) is None:
        raise ValueError("concept_id does not exist")
    if question_in.relationship_id is not None and get_relationship(db, question_in.relationship_id) is None:
        raise ValueError("relationship_id does not exist")

    question = models.Question(**question_in.model_dump())
    db.add(question)
    db.commit()
    db.refresh(question)
    return question


def list_graph_views(db: Session, root_concept_id: int) -> list[models.GraphView]:
    return (
        db.query(models.GraphView)
        .filter(models.GraphView.root_concept_id == root_concept_id)
        .order_by(models.GraphView.sort_order.asc(), models.GraphView.id.asc())
        .all()
    )


def get_graph_view(db: Session, view_id: int) -> models.GraphView | None:
    return db.query(models.GraphView).filter(models.GraphView.id == view_id).first()


def create_graph_view(db: Session, view_in: schemas.GraphViewCreate) -> models.GraphView:
    if get_concept(db, view_in.root_concept_id) is None:
        raise ValueError("root_concept_id does not exist")

    view = models.GraphView(**view_in.model_dump())
    db.add(view)
    db.commit()
    db.refresh(view)
    return view


def update_graph_view(db: Session, view: models.GraphView, view_in: schemas.GraphViewUpdate) -> models.GraphView:
    for key, value in view_in.model_dump(exclude_unset=True).items():
        setattr(view, key, value)
    view.updated_at = utc_now()
    db.commit()
    db.refresh(view)
    return view


def delete_graph_view(db: Session, view: models.GraphView) -> None:
    db.delete(view)
    db.commit()


def get_graph_view_node(db: Session, node_id: int) -> models.GraphViewNode | None:
    return db.query(models.GraphViewNode).filter(models.GraphViewNode.id == node_id).first()


def _existing_view_node_for_concept(
    db: Session, graph_view_id: int, concept_id: int
) -> models.GraphViewNode | None:
    return (
        db.query(models.GraphViewNode)
        .filter(
            models.GraphViewNode.graph_view_id == graph_view_id,
            models.GraphViewNode.concept_id == concept_id,
        )
        .first()
    )


def add_node_to_view(
    db: Session, view: models.GraphView, node_in: schemas.GraphViewNodeCreate
) -> models.GraphViewNode:
    if node_in.concept_id is not None:
        if get_concept(db, node_in.concept_id) is None:
            raise ValueError("concept_id does not exist")

        existing = _existing_view_node_for_concept(db, view.id, node_in.concept_id)
        if existing is not None:
            return existing

    node_type = "concept" if node_in.concept_id is not None else "note"
    node = models.GraphViewNode(
        graph_view_id=view.id,
        concept_id=node_in.concept_id,
        label=node_in.label,
        node_type=node_type,
        x=node_in.x,
        y=node_in.y,
    )
    db.add(node)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        if node_in.concept_id is not None:
            existing = _existing_view_node_for_concept(db, view.id, node_in.concept_id)
            if existing is not None:
                return existing
        raise
    db.refresh(node)
    return node


def update_graph_view_node(
    db: Session, node: models.GraphViewNode, node_in: schemas.GraphViewNodeUpdate
) -> models.GraphViewNode:
    for key, value in node_in.model_dump(exclude_unset=True).items():
        setattr(node, key, value)
    node.updated_at = utc_now()
    db.commit()
    db.refresh(node)
    return node


def delete_graph_view_node(db: Session, node: models.GraphViewNode) -> None:
    db.delete(node)
    db.commit()


def get_graph_view_edge(db: Session, edge_id: int) -> models.GraphViewEdge | None:
    return db.query(models.GraphViewEdge).filter(models.GraphViewEdge.id == edge_id).first()


def create_graph_view_edge(
    db: Session, view: models.GraphView, edge_in: schemas.GraphViewEdgeCreate
) -> models.GraphViewEdge:
    if edge_in.source_view_node_id == edge_in.target_view_node_id:
        raise ValueError("source and target nodes must be different")

    source = get_graph_view_node(db, edge_in.source_view_node_id)
    target = get_graph_view_node(db, edge_in.target_view_node_id)
    if source is None or target is None:
        raise ValueError("source_view_node_id and target_view_node_id must both exist")
    if source.graph_view_id != view.id or target.graph_view_id != view.id:
        raise ValueError("source and target nodes must belong to this view")

    edge = models.GraphViewEdge(
        graph_view_id=view.id,
        source_view_node_id=edge_in.source_view_node_id,
        target_view_node_id=edge_in.target_view_node_id,
        label=edge_in.label,
        relationship_type=edge_in.relationship_type,
    )
    db.add(edge)
    db.commit()
    db.refresh(edge)
    return edge


def update_graph_view_edge(
    db: Session, edge: models.GraphViewEdge, edge_in: schemas.GraphViewEdgeUpdate
) -> models.GraphViewEdge:
    for key, value in edge_in.model_dump(exclude_unset=True).items():
        setattr(edge, key, value)
    edge.updated_at = utc_now()
    db.commit()
    db.refresh(edge)
    return edge


def delete_graph_view_edge(db: Session, edge: models.GraphViewEdge) -> None:
    db.delete(edge)
    db.commit()

