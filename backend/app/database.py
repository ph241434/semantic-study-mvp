from collections.abc import Generator
from contextvars import ContextVar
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

# The vault the current request works in (set from the X-Vault header in main.py). Reads are limited to it below, and
# new rows default to it (models.VaultScoped). Startup work that spans vaults passes execution_options(all_vaults=True).
current_vault: ContextVar[int] = ContextVar("current_vault", default=1)


@event.listens_for(Session, "do_orm_execute")
def hide_trashed_records(statement) -> None:
    if not statement.is_select:
        return
    options = []
    if not statement.execution_options.get("all_vaults"):
        options.extend(_vault_criteria(current_vault.get()))
    if not statement.execution_options.get("include_deleted"):
        options.extend(_trash_criteria())
    if options:
        statement.statement = statement.statement.options(*options)


def _vault_criteria(vault: int) -> list:
    """Only the current vault: its own rows, plus steps, connections and relationships of its flowcharts and concepts."""
    from . import models

    charts = models.Flowchart.__table__.c
    vault_charts = select(charts.id).where(charts.vault_id == vault)
    concepts = models.Concept.__table__.c
    vault_concepts = select(concepts.id).where(concepts.vault_id == vault)
    return [
        with_loader_criteria(models.VaultScoped, lambda model: model.vault_id == vault, include_aliases=True),
        with_loader_criteria(models.FlowNode, lambda model: model.flowchart_id.in_(vault_charts), include_aliases=True),
        with_loader_criteria(models.FlowEdge, lambda model: model.flowchart_id.in_(vault_charts), include_aliases=True),
        with_loader_criteria(models.Relationship, lambda model: model.source_concept_id.in_(vault_concepts), include_aliases=True),
    ]


def _trash_criteria() -> list:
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

    return [
        with_loader_criteria(models.Trashable, lambda model: model.deleted_at.is_(None), include_aliases=True),
        with_loader_criteria(models.KnowledgeEntry, lambda model: or_(model.concept_id.is_(None), model.concept_id.in_(active_concepts)), include_aliases=True),
        with_loader_criteria(models.Relationship, lambda model: model.source_concept_id.in_(active_concepts) & model.target_concept_id.in_(active_concepts), include_aliases=True),
        with_loader_criteria(models.GraphView, lambda model: model.root_concept_id.in_(active_concepts), include_aliases=True),
        with_loader_criteria(models.GraphViewNode, lambda model: model.id.in_(active_view_nodes), include_aliases=True),
        with_loader_criteria(models.GraphViewEdge, lambda model: model.source_view_node_id.in_(active_view_nodes) & model.target_view_node_id.in_(active_view_nodes), include_aliases=True),
        with_loader_criteria(models.Question, lambda model: or_(model.concept_id.is_(None), model.concept_id.in_(active_concepts)) & or_(model.relationship_id.is_(None), model.relationship_id.in_(active_relationships)), include_aliases=True),
    ]


def init_db() -> None:
    from . import models  # noqa: F401
    from .migrations import run_migrations

    Base.metadata.create_all(bind=engine)
    run_migrations(engine)
    # Every concept has a concept file in a folder: ones made before that rule are filed once, by their connections.
    from .promote_service import file_unfiled_concepts

    session = SessionLocal()
    try:
        file_unfiled_concepts(session, engine)
        # Flowcharts made on the canvas are written on their concept's page, once.
        from .flowchart_text import flowcharts_into_concepts

        flowcharts_into_concepts(session, engine)
    finally:
        session.close()


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

