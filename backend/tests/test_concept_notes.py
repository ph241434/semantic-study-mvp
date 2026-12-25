import json

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app import models
from app.concept_service import parse_relation
from app.migrations import run_migrations


OWNER = {"X-Workspace-Session": "concept-notes-test"}


def concept(client: TestClient, name: str, **extra) -> dict:
    response = client.post("/workspace/concepts", json={"name": name, **extra}, headers=OWNER)
    assert response.status_code == 201, response.text
    return response.json()


def save_page(client: TestClient, concept_id: int, texts: list[str | tuple[str, int]], **headers) -> dict:
    blocks = [
        {"id": f"b{index}", "text": item if isinstance(item, str) else item[0], "depth": 0 if isinstance(item, str) else item[1], "collapsed": False}
        for index, item in enumerate(texts)
    ]
    response = client.patch(f"/workspace/concepts/{concept_id}", json={"blocks": blocks}, headers={**OWNER, **headers})
    assert response.status_code == 200, response.text
    return response


def relationships(db_session: Session, source_id: int) -> list[tuple[str, int, str]]:
    rows = db_session.query(models.Relationship).filter_by(source_concept_id=source_id).order_by(models.Relationship.id)
    return [(row.relationship_type, row.target_concept_id, row.description) for row in rows]


def test_relation_bullets_parse_type_targets_and_explanation():
    assert parse_relation("uses:: [[c:4]] — to pick the closest node") == ("USES", [4], "to pick the closest node")
    assert parse_relation("Contrasts with:: [[c:4]], [[c:9]]") == ("CONTRASTS_WITH", [4, 9], "")
    assert parse_relation("depends-on :: [[c:7]] and [[c:8]] for ordering") == ("DEPENDS_ON", [7, 8], "for ordering")
    assert parse_relation("Note:: nothing linked here") is None
    assert parse_relation("Just text with [[c:4]]") is None


def test_creating_a_concept_by_citing_it_with_optional_details(client: TestClient, db_session: Session):
    queue = concept(client, "Priority queue")
    assert queue["blocks"] == [] and queue["description"] == ""

    created = client.post("/workspace/concepts", json={
        "name": " Dijkstra ", "concept_type": "algorithm", "description": "Greedy shortest paths",
        "relation": {"type": "uses", "target_id": queue["id"]},
    }, headers=OWNER)
    assert created.status_code == 201, created.text
    body = created.json()
    assert (body["name"], body["concept_type"], body["description"]) == ("Dijkstra", "algorithm", "Greedy shortest paths")
    assert [item["text"] for item in body["blocks"]] == ["Greedy shortest paths", f"uses:: [[c:{queue['id']}]]"]
    assert relationships(db_session, body["id"]) == [("USES", queue["id"], "")]
    assert created.headers["X-Workspace-Label"] == "Create%20concept"

    assert client.post("/workspace/concepts", json={"name": "dijkstra"}, headers=OWNER).status_code == 201  # names are case-sensitive
    assert client.post("/workspace/concepts", json={"name": "Dijkstra"}, headers=OWNER).status_code == 409
    assert client.post("/workspace/concepts", json={"name": "Lonely", "relation": {"type": "uses", "target_id": 9999}}, headers=OWNER).status_code == 400


def test_saving_a_page_syncs_relationships_and_keeps_review_data(client: TestClient, db_session: Session):
    source, heap, queue, graph = (concept(client, name) for name in ("Dijkstra", "Heap", "Priority queue", "Graph"))
    save_page(client, source["id"], [
        "**Greedy** shortest *paths*",
        f"uses:: [[c:{queue['id']}]] — to pick the closest node",
        (f"uses:: [[c:{heap['id']}]], [[c:{source['id']}]]", 1),  # self-links are ignored
        f"Works on any [[c:{graph['id']}]]",
    ])
    assert relationships(db_session, source["id"]) == [("USES", queue["id"], "to pick the closest node"), ("USES", heap["id"], "")]
    assert client.get(f"/concepts/{source['id']}").json()["description"] == "Greedy shortest paths"

    queue_row = db_session.query(models.Relationship).filter_by(source_concept_id=source["id"], target_concept_id=queue["id"]).one()
    queue_row.mastery_score = 0.8
    db_session.commit()
    kept_id = queue_row.id

    save_page(client, source["id"], [
        "Finds shortest paths",
        f"uses:: [[c:{queue['id']}]] — min-priority queue",
        f"requires:: [[c:{graph['id']}]]",
    ])
    db_session.expire_all()
    rows = db_session.query(models.Relationship).filter_by(source_concept_id=source["id"]).order_by(models.Relationship.id).all()
    assert [(row.relationship_type, row.target_concept_id, row.description) for row in rows] == [
        ("USES", queue["id"], "min-priority queue"), ("REQUIRES", graph["id"], ""),
    ]
    assert (rows[0].id, rows[0].mastery_score) == (kept_id, 0.8)  # same row, review data intact
    assert client.get(f"/concepts/{source['id']}").json()["description"] == "Finds shortest paths"


def test_legacy_relationship_and_description_edits_update_the_page(client: TestClient, db_session: Session):
    source, target, other = (concept(client, name) for name in ("RSA", "Keys", "Primes"))
    created = client.post("/relationships", json={"source_concept_id": source["id"], "target_concept_id": target["id"], "relationship_type": "uses", "description": "a key pair"})
    assert created.status_code == 201, created.text
    page = lambda: [item["text"] for item in client.get(f"/concepts/{source['id']}").json()["blocks"]]
    assert page() == [f"uses:: [[c:{target['id']}]] — a key pair"]

    client.patch(f"/relationships/{created.json()['id']}", json={"description": "public and private"})
    assert page() == [f"uses:: [[c:{target['id']}]] — public and private"]
    client.patch(f"/relationships/{created.json()['id']}", json={"target_concept_id": other["id"]})
    assert page() == [f"uses:: [[c:{other['id']}]] — public and private"]

    client.patch(f"/concepts/{source['id']}", json={"description": "Public-key cryptosystem"})
    assert page() == ["Public-key cryptosystem", f"uses:: [[c:{other['id']}]] — public and private"]

    assert client.delete(f"/relationships/{created.json()['id']}").status_code == 204
    assert page() == ["Public-key cryptosystem"]
    assert client.post("/concepts", json={"name": "Legacy", "description": "Made with the old form"}).json()["blocks"][0]["text"] == "Made with the old form"


def test_undo_and_redo_restore_the_page_and_its_relationships(client: TestClient, db_session: Session):
    source, target = concept(client, "Dijkstra"), concept(client, "Heap")
    response = save_page(client, source["id"], ["Shortest paths", f"uses:: [[c:{target['id']}]]"])
    action = response.headers["X-Workspace-Action"]
    assert response.headers["X-Workspace-Label"] == "Edit%20concept"
    assert json.loads(response.headers["X-Workspace-Changes"])["concepts"] is True

    undone = client.post(f"/workspace/history/{action}/undo", headers=OWNER)
    assert undone.status_code == 200, undone.text
    db_session.expire_all()
    assert relationships(db_session, source["id"]) == []
    assert client.get(f"/concepts/{source['id']}").json()["blocks"] == []

    assert client.post(f"/workspace/history/{action}/redo", headers=OWNER).status_code == 200
    db_session.expire_all()
    assert relationships(db_session, source["id"]) == [("USES", target["id"], "")]
    assert client.get(f"/concepts/{source['id']}").json()["description"] == "Shortest paths"
    # Trash still lists only trashable things.
    assert client.get("/workspace/trash").status_code == 200


def test_search_matches_concept_page_text(client: TestClient):
    target = concept(client, "Heap")
    source = concept(client, "Dijkstra")
    save_page(client, source["id"], ["Greedy", f"uses:: [[c:{target['id']}]] — a binary heap keeps it fast"])
    results = client.get("/workspace/search", params={"q": "binary heap"}).json()
    assert any(item["kind"] == "concept" and item["id"] == source["id"] for item in results)


def test_migration_builds_pages_after_a_backup_and_runs_once(tmp_path):
    database = tmp_path / "semantic_study.db"
    engine = create_engine(f"sqlite:///{database}")
    models.Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE concepts DROP COLUMN blocks"))
        for concept_id, name, description in ((1, "AES", "A symmetric cipher."), (2, "Keys", "Secret values."), (3, "Bare", "")):
            connection.execute(text(
                "INSERT INTO concepts (id, name, description, concept_type, mastery_score, confidence, review_interval_days, created_at, updated_at) "
                "VALUES (:id, :name, :description, 'concept', 0, 0.3, 1, '2026-01-01', '2026-01-01')"
            ), {"id": concept_id, "name": name, "description": description})
        connection.execute(text(
            "INSERT INTO relationships (id, source_concept_id, target_concept_id, relationship_type, description, mastery_score, confidence, review_interval_days, created_at, updated_at) "
            "VALUES (5, 1, 2, 'REQUIRES', 'one shared key', 0.5, 0.3, 1, '2026-01-01', '2026-01-01')"
        ))

    run_migrations(engine)
    backups = list(tmp_path.glob("semantic_study.before-concept-notes-*.sqlite3"))
    assert len(backups) == 1
    with create_engine(f"sqlite:///{backups[0]}").connect() as connection:
        assert "blocks" not in {row[1] for row in connection.execute(text("PRAGMA table_info(concepts)"))}  # the copy predates the change

    with engine.connect() as connection:
        pages = {row[0]: json.loads(row[1]) for row in connection.execute(text("SELECT id, blocks FROM concepts"))}
        assert connection.execute(text("SELECT count(*), max(mastery_score) FROM relationships")).one() == (1, 0.5)
    assert [item["text"] for item in pages[1]] == ["A symmetric cipher.", "requires:: [[c:2]] — one shared key"]
    assert [item["text"] for item in pages[2]] == ["Secret values."]
    assert pages[3] == []

    run_migrations(engine)
    assert len(list(tmp_path.glob("semantic_study.before-concept-notes-*.sqlite3"))) == 1  # nothing left to do: no new backup


def test_mentions_include_citing_concept_pages_but_not_relationship_bullets(client: TestClient):
    graph, source = concept(client, "Graph"), concept(client, "Dijkstra")
    save_page(client, source["id"], [f"Works on any [[c:{graph['id']}]]", f"requires:: [[c:{graph['id']}]]"])
    body = client.get(f"/concepts/{graph['id']}/mentions").json()
    assert body["pages"] == [{"concept_id": source["id"], "concept_name": "Dijkstra", "block_id": "b0", "text": "Works on any Graph", "under": []}]


def test_a_type_line_sets_the_kind_and_is_not_the_summary(client: TestClient):
    heap = concept(client, "Dijkstra")
    save_page(client, heap["id"], ["type:: algorithm", "Shortest paths from one source."])
    body = client.get(f"/concepts/{heap['id']}").json()
    assert (body["concept_type"], body["description"]) == ("algorithm", "Shortest paths from one source.")
    save_page(client, heap["id"], ["Shortest paths from one source.", "type:: banana"])  # not a kind: an ordinary line
    assert client.get(f"/concepts/{heap['id']}").json()["concept_type"] == "algorithm"  # without a type line the kind stays


def test_new_pages_are_written_in_text_lines(client: TestClient):
    created = concept(client, "Heap", description="A tree with an order.")
    assert [item.get("style") for item in client.get(f"/concepts/{created['id']}").json()["blocks"]] == ["text"]


def test_migration_turns_all_bullet_pages_into_text_lines_once(tmp_path):
    database = tmp_path / "semantic_study.db"
    engine = create_engine(f"sqlite:///{database}")
    models.Base.metadata.create_all(engine)
    bullets = [{"id": "a", "text": "Old page", "depth": 0, "collapsed": False}, {"id": "b", "text": "a point", "depth": 1, "collapsed": False}]
    written = [{"id": "c", "text": "Newer page", "depth": 0, "collapsed": False, "style": "text"}, {"id": "d", "text": "a deliberate bullet", "depth": 0, "collapsed": False}]
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO vaults (id, name, created_at) VALUES (1, 'My notebook', '2026-01-01')"))
        for concept_id, name, blocks in ((1, "Old", bullets), (2, "Newer", written)):
            connection.execute(text(
                "INSERT INTO concepts (id, vault_id, name, description, concept_type, mastery_score, confidence, review_interval_days, created_at, updated_at, blocks) "
                "VALUES (:id, 1, :name, '', 'concept', 0, 0.3, 1, '2026-01-01', '2026-01-01', :blocks)"
            ), {"id": concept_id, "name": name, "blocks": json.dumps(blocks)})

    run_migrations(engine)
    assert len(list(tmp_path.glob("semantic_study.before-concept-pages-as-text-*.sqlite3"))) == 1
    with engine.connect() as connection:
        pages = {row[0]: json.loads(row[1]) for row in connection.execute(text("SELECT id, blocks FROM concepts"))}
    assert [(item["text"], item["depth"], item.get("style")) for item in pages[1]] == [("Old page", 0, "text"), ("a point", 1, "text")]
    assert pages[2] == written  # written since: left as it is
    run_migrations(engine)
    assert len(list(tmp_path.glob("semantic_study.before-concept-pages-as-text-*.sqlite3"))) == 1
