import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy import create_engine, inspect, text

from app.migrations import ensure_vaults


SECOND = {"X-Vault": "2", "X-Workspace-Session": "vault-two"}
FIRST = {"X-Vault": "1", "X-Workspace-Session": "vault-one"}


def second_vault(client: TestClient) -> dict:
    assert [item["name"] for item in client.get("/vaults").json()] == ["My notebook"]
    response = client.post("/vaults", json={"name": " Physics "})
    assert response.status_code == 201, response.text
    vault = response.json()
    assert (vault["id"], vault["name"]) == (2, "Physics")
    return vault


def test_each_vault_only_sees_its_own_files(client: TestClient):
    second_vault(client)
    folder = client.post("/knowledge", json={"name": "Mechanics"}, headers=SECOND).json()
    chart = client.post("/flowcharts", json={"name": "Projectile motion", "folder_id": folder["id"]}, headers=SECOND).json()
    step = client.post(f"/flowcharts/{chart['id']}/nodes", json={"label": "Resolve velocity"}, headers=SECOND).json()
    note = client.post("/notes", json={"name": "Lecture 1"}, headers=SECOND).json()
    force = client.post("/workspace/concepts", json={"name": "Force"}, headers=SECOND).json()
    client.patch(f"/notes/{note['id']}", json={"blocks": [{"id": "a", "text": f"Net [[c:{force['id']}]] gives acceleration", "depth": 0, "collapsed": False}]}, headers=SECOND)
    mine = client.post("/notes", json={"name": "Cooking"}, headers=FIRST).json()

    for path, key in (("/flowcharts", "name"), ("/notes", "name"), ("/concepts", "name")):
        assert [item[key] for item in client.get(path, headers=SECOND).json()] in (["Projectile motion"], ["Lecture 1"], ["Force"]), path
    # A concept cited by a new name gets a concept file: in that vault's own Inbox, as nothing connects it yet.
    assert sorted(item["name"] for item in client.get("/knowledge", headers=SECOND).json()) == ["Force", "Inbox", "Mechanics"]
    assert client.get("/knowledge", headers=FIRST).json() == []
    assert client.get("/flowcharts", headers=FIRST).json() == []
    assert [item["name"] for item in client.get("/notes", headers=FIRST).json()] == ["Cooking"]
    assert client.get("/concepts", headers=FIRST).json() == []
    assert client.get("/notes").json()[0]["id"] == mine["id"]  # no header means the first vault

    # Opening something from another vault behaves as if it doesn't exist.
    assert client.get(f"/notes/{note['id']}", headers=FIRST).status_code == 404
    assert client.get(f"/flowcharts/{chart['id']}", headers=FIRST).status_code == 404
    assert client.patch(f"/flow-nodes/{step['id']}", json={"label": "Hijack"}, headers=FIRST).status_code == 404

    # Search, backlinks and the review list follow the vault too.
    assert client.get("/workspace/search", params={"q": "lecture"}, headers=FIRST).json() == []
    assert [item["title"] for item in client.get("/workspace/search", params={"q": "lecture"}, headers=SECOND).json()] == ["Lecture 1"]
    assert len(client.get(f"/concepts/{force['id']}/mentions", headers=SECOND).json()["notes"]) == 1
    client.post(f"/recall/flowcharts/{chart['id']}", headers=SECOND)
    assert [item["name"] for item in client.get("/recall/review-list", headers=SECOND).json()] == ["Projectile motion"]
    assert client.get("/recall/review-list", headers=FIRST).json() == []

    # Trash is per vault.
    assert client.delete(f"/notes/{note['id']}", headers=SECOND).status_code == 204
    assert [item["name"] for item in client.get("/workspace/trash", headers=SECOND).json()] == ["Lecture 1"]
    assert client.get("/workspace/trash", headers=FIRST).json() == []


def test_concept_names_are_unique_within_a_vault_only(client: TestClient):
    second_vault(client)
    assert client.post("/workspace/concepts", json={"name": "Energy"}, headers=FIRST).status_code == 201
    assert client.post("/workspace/concepts", json={"name": "Energy"}, headers=SECOND).status_code == 201
    assert client.post("/workspace/concepts", json={"name": "Energy"}, headers=SECOND).status_code == 409
    other = client.post("/workspace/concepts", json={"name": "Work"}, headers=SECOND).json()
    assert client.patch(f"/workspace/concepts/{other['id']}", json={"name": "Energy"}, headers=SECOND).status_code == 409


def test_vaults_can_be_renamed_and_only_deleted_when_empty(client: TestClient):
    vault = second_vault(client)
    assert client.patch(f"/vaults/{vault['id']}", json={"name": "Physics 101"}).json()["name"] == "Physics 101"
    note = client.post("/notes", json={"name": "Draft"}, headers=SECOND).json()
    assert client.delete(f"/vaults/{vault['id']}").status_code == 409
    client.delete(f"/notes/{note['id']}", headers=SECOND)
    assert client.delete(f"/vaults/{vault['id']}").status_code == 409  # Trash still holds it
    third = client.post("/vaults", json={"name": "Empty"}).json()
    assert client.delete(f"/vaults/{third['id']}").status_code == 204
    assert client.delete("/vaults/1").status_code == 409  # the first vault always stays, even when empty


def test_the_first_vault_cannot_be_deleted(client: TestClient):
    assert client.get("/vaults").json()[0]["id"] == 1
    assert client.delete("/vaults/1").status_code == 409


def test_migration_moves_existing_data_into_my_vault_after_a_backup(tmp_path):
    database = tmp_path / "semantic_study.db"
    engine = create_engine(f"sqlite:///{database}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE concepts (id INTEGER PRIMARY KEY, name VARCHAR(140) NOT NULL, deleted_at DATETIME)"))
        connection.execute(text("CREATE UNIQUE INDEX ix_concepts_name ON concepts (name)"))
        connection.execute(text("CREATE TABLE notes (id INTEGER PRIMARY KEY, name TEXT)"))
        connection.execute(text("CREATE TABLE flowcharts (id INTEGER PRIMARY KEY, name TEXT)"))
        connection.execute(text("CREATE TABLE knowledge_entries (id INTEGER PRIMARY KEY, name TEXT)"))
        connection.execute(text("INSERT INTO concepts (id, name) VALUES (1, 'Hashing')"))
        connection.execute(text("INSERT INTO notes (id, name) VALUES (5, 'Old note')"))

    assert ensure_vaults(engine) is not None
    assert len(list(tmp_path.glob("semantic_study.before-vaults-*.sqlite3"))) == 1
    with engine.connect() as connection:
        assert connection.execute(text("SELECT id, name FROM vaults")).all() == [(1, "My notebook")]
        assert connection.execute(text("SELECT vault_id FROM concepts")).scalar() == 1
        assert connection.execute(text("SELECT vault_id FROM notes")).scalar() == 1
        # Same name in another vault is now allowed; the same name in the same vault still isn't.
        connection.execute(text("INSERT INTO vaults (id, name, sort_order, created_at) VALUES (2, 'Other', 1, CURRENT_TIMESTAMP)"))
        connection.execute(text("INSERT INTO concepts (id, name, vault_id) VALUES (2, 'Hashing', 2)"))
    indexes = {index["name"]: index["unique"] for index in inspect(engine).get_indexes("concepts")}
    assert bool(indexes["ix_concepts_vault_name"]) and not indexes["ix_concepts_name"]

    # A notebook from before: its index also counted concepts in Trash. Now one there doesn't hold on to its name.
    with engine.begin() as connection:
        connection.execute(text("DROP INDEX ix_concepts_vault_name"))
        connection.execute(text("CREATE UNIQUE INDEX ix_concepts_vault_name ON concepts(vault_id, name)"))
    assert ensure_vaults(engine) is None  # already done: no second backup
    assert len(list(tmp_path.glob("semantic_study.before-vaults-*.sqlite3"))) == 1
    with engine.begin() as connection:
        connection.execute(text("UPDATE concepts SET deleted_at = '2026-01-01' WHERE id = 1"))
        connection.execute(text("INSERT INTO concepts (id, name, vault_id) VALUES (3, 'Hashing', 1)"))
    with pytest.raises(IntegrityError), engine.begin() as connection:
        connection.execute(text("INSERT INTO concepts (id, name, vault_id) VALUES (4, 'Hashing', 1)"))


def test_a_notebook_keeps_the_attributes_its_owner_chose(client: TestClient):
    assert client.get("/vaults").json()[0]["attributes"] == []  # none are built in
    chosen = client.patch("/vaults/1", json={"attributes": ["in my  words ", "", "Exam", "exam", "Où on le voit", "fails when?"]}).json()
    assert chosen["attributes"] == ["in my words", "Exam", "Où on le voit", "fails when?"]
    assert chosen["name"] == "My notebook"
    assert client.patch("/vaults/1", json={"name": "Study"}).json()["attributes"] == chosen["attributes"]
    assert client.patch("/vaults/1", json={"attributes": ["std::vector"]}).status_code == 422
    assert client.patch("/vaults/1", json={"attributes": []}).json()["attributes"] == []


def test_a_notebook_keeps_what_recall_asks_about(client: TestClient):
    assert client.get("/vaults").json()[0]["recall_attributes"] == []
    client.patch("/vaults/1", json={"attributes": ["exam"]})
    chosen = client.patch("/vaults/1", json={"recall_attributes": ["runtime", "Runtime", "in  my words"]}).json()
    assert (chosen["recall_attributes"], chosen["attributes"]) == (["runtime", "in my words"], ["exam"])
    assert client.patch("/vaults/1", json={"recall_attributes": ["std::vector"]}).status_code == 422
    assert client.patch("/vaults/1", json={"recall_attributes": []}).json()["recall_attributes"] == []


def test_attributes_describe_and_connect_a_concept_under_any_name(client: TestClient):
    heap = client.post("/concepts", json={"name": "Heap", "description": "", "concept_type": "concept"}).json()
    kahn = client.post("/concepts", json={"name": "Kahn", "description": "", "concept_type": "concept"}).json()
    lines = [("où:: [[c:%d]]" % heap["id"], 0), ("question:: Which order?", 0), ("flowchart:: Steps", 0), ("x:: a step", 1)]
    blocks = [{"id": str(at), "text": text, "depth": depth, "collapsed": False} for at, (text, depth) in enumerate(lines)]
    saved = client.patch(f"/workspace/concepts/{kahn['id']}", json={"blocks": blocks, "base": kahn["version"]})
    assert saved.status_code == 200, saved.text
    listed = next(item for item in client.get("/concepts?pages=false").json() if item["name"] == "Kahn")
    assert listed["blocks"] is None  # the light list still names what is recorded
    assert listed["attributes"] == [{"label": "où", "value": f"[[c:{heap['id']}]]"}, {"label": "question", "value": "Which order?"}]
    assert client.get(f"/concepts/{kahn['id']}").json()["description"] == "Which order?"
    assert [(item["source_concept_id"], item["target_concept_id"]) for item in client.get("/relationships").json()] == [(kahn["id"], heap["id"])]
