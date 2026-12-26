from pathlib import Path

from sqlalchemy import create_engine, inspect, text

from app.database import Base
from app.migrations import ensure_flowchart_sort_order, run_migrations


def old_schema_engine(tmp_path: Path):
    """A database shaped like one created before flowcharts had a sort_order column, with a few rows in it."""
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as connection:
        connection.execute(
            text(
                "CREATE TABLE knowledge_entries (id INTEGER PRIMARY KEY, parent_id INTEGER, name VARCHAR(140) NOT NULL, "
                "entry_type VARCHAR(20) NOT NULL, concept_id INTEGER, sort_order INTEGER NOT NULL, created_at DATETIME NOT NULL)"
            )
        )
        connection.execute(
            text(
                "CREATE TABLE flowcharts (id INTEGER PRIMARY KEY, name VARCHAR(140) NOT NULL, description TEXT NOT NULL, "
                "folder_id INTEGER, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)"
            )
        )
        connection.execute(
            text(
                "CREATE TABLE flow_nodes (id INTEGER PRIMARY KEY, flowchart_id INTEGER NOT NULL, concept_id INTEGER, "
                "label VARCHAR(140) NOT NULL, description TEXT NOT NULL, node_type VARCHAR(20) NOT NULL, "
                "child_flowchart_id INTEGER, x FLOAT, y FLOAT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)"
            )
        )
        now = "2026-01-01 00:00:00"
        connection.execute(
            text("INSERT INTO knowledge_entries VALUES (1, NULL, 'Folder', 'folder', NULL, 0, :now)"), {"now": now}
        )
        for flowchart_id, name, folder_id in [
            (1, "Detail in folder", 1),
            (2, "Top-level in folder", 1),
            (3, "Second top-level in folder", 1),
            (4, "Unfiled B", None),
            (5, "Unfiled A", None),
        ]:
            connection.execute(
                text("INSERT INTO flowcharts VALUES (:id, :name, 'kept', :folder_id, :now, :now)"),
                {"id": flowchart_id, "name": name, "folder_id": folder_id, "now": now},
            )
        # Flowchart 1 is opened by a node of flowchart 2, so the old sidebar listed it after the top-level ones.
        connection.execute(
            text("INSERT INTO flow_nodes VALUES (1, 2, NULL, 'Step', '', 'process', 1, NULL, NULL, :now, :now)"),
            {"now": now},
        )
    return engine


def flowchart_rows(engine) -> list[tuple]:
    with engine.connect() as connection:
        return [
            tuple(row)
            for row in connection.execute(
                text("SELECT id, name, description, folder_id, sort_order FROM flowcharts ORDER BY id")
            )
        ]


def test_migration_adds_sort_order_and_keeps_every_row_in_its_old_display_order(tmp_path: Path):
    engine = old_schema_engine(tmp_path)

    assert ensure_flowchart_sort_order(engine) is True

    assert "sort_order" in {column["name"] for column in inspect(engine).get_columns("flowcharts")}
    assert flowchart_rows(engine) == [
        (1, "Detail in folder", "kept", 1, 2),  # detail flowcharts were listed last
        (2, "Top-level in folder", "kept", 1, 0),
        (3, "Second top-level in folder", "kept", 1, 1),
        (4, "Unfiled B", "kept", None, 0),
        (5, "Unfiled A", "kept", None, 1),
    ]
    with engine.connect() as connection:
        assert connection.execute(text("SELECT COUNT(*) FROM flow_nodes")).scalar() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM knowledge_entries")).scalar() == 1


def test_migration_is_a_no_op_the_second_time_and_never_overwrites_a_saved_order(tmp_path: Path):
    engine = old_schema_engine(tmp_path)
    run_migrations(engine)
    with engine.begin() as connection:
        connection.execute(text("UPDATE flowcharts SET sort_order = 7 WHERE id = 2"))
    saved = flowchart_rows(engine)

    assert ensure_flowchart_sort_order(engine) is False
    run_migrations(engine)

    assert flowchart_rows(engine) == saved


def test_migration_leaves_a_freshly_created_database_alone(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'new.db'}")
    Base.metadata.create_all(bind=engine)

    assert ensure_flowchart_sort_order(engine) is False
    assert ensure_flowchart_sort_order(create_engine(f"sqlite:///{tmp_path / 'empty.db'}")) is False


def test_notebooks_get_the_attribute_lists_they_are_missing_and_keep_the_rest(tmp_path: Path):
    from app.migrations import ensure_notebook_attributes

    engine = create_engine(f"sqlite:///{tmp_path / 'older.db'}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE vaults (id INTEGER PRIMARY KEY, name VARCHAR(140) NOT NULL, attributes JSON)"))
        connection.execute(text("INSERT INTO vaults VALUES (1, 'Mine', '[\"exam\"]')"))
    ensure_notebook_attributes(engine)
    ensure_notebook_attributes(engine)  # nothing left to do
    with engine.connect() as connection:
        assert connection.execute(text("SELECT id, name, attributes, recall_attributes FROM vaults")).all() == [(1, "Mine", '["exam"]', None)]
