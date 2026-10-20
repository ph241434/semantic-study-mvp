from collections.abc import Generator
from pathlib import Path
import os

from sqlalchemy import create_engine, event, or_, select
from sqlalchemy.orm import Session, declarative_base, sessionmaker, with_loader_criteria


BACKEND_DIR = Path(__file__).resolve().parents[1]
DEFAULT_DB_PATH = BACKEND_DIR / "semantic_study.db"

DATABASE_URL = os.getenv("SEMANTIC_STUDY_DATABASE_URL", f"sqlite:///{DEFAULT_DB_PATH}")

connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}

engine = create_engine(DATABASE_URL, connect_args=connect_args)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


@event.listens_for(Session, "do_orm_execute")
def hide_trashed_records(statement) -> None:
    if statement.is_select and not statement.execution_options.get("include_deleted"):
        from . import models

        # Hide references rather than deleting them, so restoring a concept restores its context too.
        concepts = models.Concept.__table__.c
        active_concepts = select(concepts.id).where(concepts.deleted_at.is_(None))
        relationships = models.Relationship.__table__.c
        active_relationships = select(relationships.id).where(
            relationships.source_concept_id.in_(active_concepts),
            relationships.target_concept_id.in_(active_concepts),
        )
        view_nodes = models.GraphViewNode.__table__.c
        views = models.GraphView.__table__.c
        active_views = select(views.id).where(views.root_concept_id.in_(active_concepts))
        active_view_nodes = select(view_nodes.id).where(
            view_nodes.graph_view_id.in_(active_views),
            or_(view_nodes.concept_id.is_(None), view_nodes.concept_id.in_(active_concepts))
        )

        statement.statement = statement.statement.options(
            with_loader_criteria(models.Trashable, lambda model: model.deleted_at.is_(None), include_aliases=True),
            with_loader_criteria(models.KnowledgeEntry, lambda model: or_(model.concept_id.is_(None), model.concept_id.in_(active_concepts)), include_aliases=True),
            with_loader_criteria(models.Relationship, lambda model: model.source_concept_id.in_(active_concepts) & model.target_concept_id.in_(active_concepts), include_aliases=True),
            with_loader_criteria(models.GraphView, lambda model: model.root_concept_id.in_(active_concepts), include_aliases=True),
            with_loader_criteria(models.GraphViewNode, lambda model: model.id.in_(active_view_nodes), include_aliases=True),
            with_loader_criteria(models.GraphViewEdge, lambda model: model.source_view_node_id.in_(active_view_nodes) & model.target_view_node_id.in_(active_view_nodes), include_aliases=True),
            with_loader_criteria(models.Question, lambda model: or_(model.concept_id.is_(None), model.concept_id.in_(active_concepts)) & or_(model.relationship_id.is_(None), model.relationship_id.in_(active_relationships)), include_aliases=True),
        )


def init_db() -> None:
    from . import models  # noqa: F401
    from .migrations import run_migrations

    Base.metadata.create_all(bind=engine)
    run_migrations(engine)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

