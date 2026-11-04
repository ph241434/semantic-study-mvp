"""Small, additive schema upgrades for an existing local database.

``Base.metadata.create_all`` creates missing tables but never alters an existing one, so a column added to a model
after a user's database was created has to be added here. Every step only adds; nothing is dropped, rewritten or
reseeded, and each step checks first so running it again is a no-op.
"""

from datetime import datetime
from pathlib import Path
import sqlite3

from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine


def ensure_flowchart_sort_order(engine: Engine) -> bool:
    """Add ``flowcharts.sort_order`` when it is missing. Returns True if the column was added by this call.

    Existing flowcharts are numbered 0..n-1 inside each folder in the order the sidebar used before the column
    existed (top-level flowcharts first, then detail flowcharts, each by id), so nothing visibly moves.
    """
    inspector = inspect(engine)
    if "flowcharts" not in inspector.get_table_names():
        return False
    if any(column["name"] == "sort_order" for column in inspector.get_columns("flowcharts")):
        return False

    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE flowcharts ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"))
        rows = connection.execute(
            text(
                "SELECT f.id, f.folder_id, "
                "(SELECT COUNT(*) FROM flow_nodes n WHERE n.child_flowchart_id = f.id) AS used_by "
                "FROM flowcharts f"
            )
        ).all()
        groups: dict[int | None, list[tuple[int, int]]] = {}
        for flowchart_id, folder_id, used_by in rows:
            groups.setdefault(folder_id, []).append((used_by, flowchart_id))
        for members in groups.values():
            for position, (_used_by, flowchart_id) in enumerate(sorted(members)):
                connection.execute(
                    text("UPDATE flowcharts SET sort_order = :position WHERE id = :id"),
                    {"position": position, "id": flowchart_id},
                )
    return True


def run_migrations(engine: Engine) -> None:
    ensure_flowchart_sort_order(engine)
    ensure_workspace_recovery(engine)
    ensure_concept_blocks(engine)
    ensure_vaults(engine)
    ensure_journal(engine)
    rename_daily_notes(engine)


def backup_database(engine: Engine, label: str) -> Path | None:
    """Copies a file-backed SQLite database next to itself as <name>.before-<label>-<timestamp>.sqlite3."""
    if engine.url.get_backend_name() != "sqlite" or not engine.url.database or engine.url.database == ":memory:":
        return None
    source = Path(engine.url.database)
    if not source.exists():
        return None
    target = source.with_name(f"{source.stem}.before-{label}-{datetime.now().strftime('%Y%m%d-%H%M%S')}.sqlite3")
    # SQLite's backup API takes a consistent copy even while the app holds a connection.
    origin, copy = sqlite3.connect(source), sqlite3.connect(target)
    try:
        origin.backup(copy)
    finally:
        copy.close()
        origin.close()
    return target


def ensure_concept_blocks(engine: Engine) -> Path | None:
    """Give concepts their own page (``concepts.blocks``) and build it from each description and relationship.

    Runs only when the column is missing or a concept still has no page, and backs the database up first.
    Nothing is removed: descriptions and relationship rows stay, the page just becomes their source.
    Returns the backup path when it did something.
    """
    import json

    from .concept_service import page_blocks

    # Plain SQL on whichever columns exist, so this also works on databases far older than the current models.
    inspector = inspect(engine)
    tables = inspector.get_table_names()
    if "concepts" not in tables:
        return None
    columns = {column["name"] for column in inspector.get_columns("concepts")}
    has_column = "blocks" in columns
    relationship_columns = {column["name"] for column in inspector.get_columns("relationships")} if "relationships" in tables else set()

    with engine.connect() as connection:
        concepts = connection.execute(text(
            f"SELECT id, {'description' if 'description' in columns else 'NULL'}, {'blocks' if has_column else 'NULL'} FROM concepts"
        )).all()
        relationships = connection.execute(text(
            "SELECT source_concept_id, relationship_type, target_concept_id, "
            f"{'description' if 'description' in relationship_columns else 'NULL'} FROM relationships ORDER BY id"
        )).all() if {"source_concept_id", "target_concept_id", "relationship_type"} <= relationship_columns else []
    by_source: dict[int, list[tuple[str, int, str | None]]] = {}
    for source, relationship_type, target, explanation in relationships:
        by_source.setdefault(source, []).append((relationship_type, target, explanation))

    def has_page(value) -> bool:
        if not value:
            return False
        return bool(json.loads(value) if isinstance(value, str) else value)

    pages = {
        concept_id: page_blocks(description, by_source.get(concept_id, []))
        for concept_id, description, blocks in concepts
        if not has_page(blocks)
    }
    pages = {concept_id: blocks for concept_id, blocks in pages.items() if blocks}
    if has_column and not pages:
        return None

    backup = backup_database(engine, "concept-notes")
    with engine.begin() as connection:
        if not has_column:
            connection.execute(text("ALTER TABLE concepts ADD COLUMN blocks JSON NOT NULL DEFAULT '[]'"))
        for concept_id, blocks in pages.items():
            connection.execute(text("UPDATE concepts SET blocks = :blocks WHERE id = :id"), {"blocks": json.dumps(blocks), "id": concept_id})
    return backup


def ensure_workspace_recovery(engine: Engine) -> None:
    from .models import WorkspaceAction, WorkspaceTrash

    WorkspaceTrash.__table__.create(engine, checkfirst=True)
    WorkspaceAction.__table__.create(engine, checkfirst=True)
    inspector = inspect(engine)
    with engine.begin() as connection:
        for table in ("knowledge_entries", "flowcharts", "flow_nodes", "flow_edges", "concepts"):
            if not inspector.has_table(table):
                continue
            names = {column["name"] for column in inspector.get_columns(table)}
            if "deleted_at" not in names:
                connection.execute(text(f"ALTER TABLE {table} ADD COLUMN deleted_at DATETIME"))
            if "trash_batch_id" not in names:
                connection.execute(text(f"ALTER TABLE {table} ADD COLUMN trash_batch_id INTEGER REFERENCES workspace_trash(id)"))
            connection.execute(text(f"CREATE INDEX IF NOT EXISTS ix_{table}_deleted_at ON {table}(deleted_at)"))
            connection.execute(text(f"CREATE INDEX IF NOT EXISTS ix_{table}_trash_batch_id ON {table}(trash_batch_id)"))


VAULT_TABLES = ("knowledge_entries", "flowcharts", "notes", "concepts")


def ensure_vaults(engine: Engine) -> Path | None:
    """Vaults: every folder, flowchart, note and concept belongs to one, and concept names are unique per vault.

    Existing data goes to a first vault, "My vault" (id 1). Backs the database up before changing any table and does
    nothing once done. Returns the backup path when it changed something.
    """
    from .models import Vault

    Vault.__table__.create(engine, checkfirst=True)
    inspector = inspect(engine)
    tables = inspector.get_table_names()
    missing = [table for table in VAULT_TABLES if table in tables and "vault_id" not in {column["name"] for column in inspector.get_columns(table)}]
    old_name_index = "concepts" in tables and any(
        index["name"] == "ix_concepts_name" and index["unique"] for index in inspector.get_indexes("concepts")
    )
    backup = backup_database(engine, "vaults") if missing or old_name_index else None
    with engine.begin() as connection:
        if connection.execute(text("SELECT count(*) FROM vaults")).scalar() == 0:
            connection.execute(text("INSERT INTO vaults (id, name, sort_order, created_at) VALUES (1, 'My vault', 0, CURRENT_TIMESTAMP)"))
        for table in missing:
            connection.execute(text(f"ALTER TABLE {table} ADD COLUMN vault_id INTEGER NOT NULL DEFAULT 1 REFERENCES vaults(id)"))
            connection.execute(text(f"CREATE INDEX IF NOT EXISTS ix_{table}_vault_id ON {table}(vault_id)"))
        if old_name_index:
            # A concept name is unique within its vault, not across all of them.
            connection.execute(text("DROP INDEX ix_concepts_name"))
            connection.execute(text("CREATE INDEX ix_concepts_name ON concepts(name)"))
        if "concepts" in tables:
            connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_concepts_vault_name ON concepts(vault_id, name)"))
    return backup


def ensure_journal(engine: Engine) -> Path | None:
    """Daily notes: ``notes.journal_date`` (one per day per vault) and the ``promotions`` table recording where
    promoted items came from. Additive only; backs the database up before changing the notes table."""
    from .models import Promotion

    inspector = inspect(engine)
    if "notes" not in inspector.get_table_names():
        return None
    columns = {column["name"] for column in inspector.get_columns("notes")}
    backup = None
    if "journal_date" not in columns:
        backup = backup_database(engine, "journal")
        with engine.begin() as connection:
            connection.execute(text("ALTER TABLE notes ADD COLUMN journal_date DATE"))
    with engine.begin() as connection:
        connection.execute(text("CREATE INDEX IF NOT EXISTS ix_notes_journal_date ON notes(journal_date)"))
        if "vault_id" in columns or "vault_id" in {column["name"] for column in inspect(engine).get_columns("notes")}:
            connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_notes_vault_journal_date ON notes(vault_id, journal_date)"))
    Promotion.__table__.create(engine, checkfirst=True)
    return backup


def rename_daily_notes(engine: Engine) -> Path | None:
    """Daily notes still carrying their first automatic name ("Wed 4 Nov 2026") take the numeric one (11/4/2026).
    A daily note renamed by hand keeps its name. Backs the database up before renaming anything."""
    from datetime import date

    from .promote_service import journal_name, old_journal_name

    inspector = inspect(engine)
    if "notes" not in inspector.get_table_names() or "journal_date" not in {column["name"] for column in inspector.get_columns("notes")}:
        return None
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT id, name, journal_date FROM notes WHERE journal_date IS NOT NULL")).all()
    renames = []
    for note_id, name, value in rows:
        day = value if isinstance(value, date) else date.fromisoformat(str(value)[:10])
        if name == old_journal_name(day):
            renames.append({"id": note_id, "name": journal_name(day)})
    if not renames:
        return None
    backup = backup_database(engine, "daily-note-names")
    with engine.begin() as connection:
        connection.execute(text("UPDATE notes SET name = :name WHERE id = :id"), renames)
    return backup
