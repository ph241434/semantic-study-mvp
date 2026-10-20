"""Small, additive schema upgrades for an existing local database.

``Base.metadata.create_all`` creates missing tables but never alters an existing one, so a column added to a model
after a user's database was created has to be added here. Every step only adds; nothing is dropped, rewritten or
reseeded, and each step checks first so running it again is a no-op.
"""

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
