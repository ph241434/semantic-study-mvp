from collections.abc import Generator
from pathlib import Path
import os

from sqlalchemy import create_engine, event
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
        from .models import Trashable

        statement.statement = statement.statement.options(
            with_loader_criteria(Trashable, lambda model: model.deleted_at.is_(None), include_aliases=True)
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

