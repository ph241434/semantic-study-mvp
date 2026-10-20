import json

import pytest
from sqlalchemy import create_engine, text

from app import models
from app.migrations import run_migrations
from app.seed import seed_database


OWNER = {"X-Workspace-Session": "concept-trash-test"}


def make_concept(client, name):
    return client.post("/concepts", json={"name": name, "concept_type": "concept"}).json()


def test_concept_trash_hides_references_and_restores_same_ids(client, db_session):
    first, second = make_concept(client, "Hidden concept"), make_concept(client, "Visible concept")
    relation = client.post("/relationships", json={"source_concept_id": first["id"], "target_concept_id": second["id"], "relationship_type": "USES"}).json()
    folder = client.post("/knowledge", json={"name": "Folder"}).json()
    entry = models.KnowledgeEntry(parent_id=folder["id"], name=first["name"], entry_type="concept", concept_id=first["id"], sort_order=3)
    db_session.add(entry)
    db_session.commit()
    entry_id = entry.id
    diagram = client.post("/flowcharts", json={"name": "Diagram"}).json()
    step = client.post(f"/flowcharts/{diagram['id']}/nodes", json={"label": "Keep this step", "concept_id": first["id"]}).json()
    question_response = client.post("/questions", json={"question_text": "Recall", "answer_text": "Answer", "question_type": "CONCEPT_RECALL", "concept_id": first["id"]})
    assert question_response.status_code == 201
    question = question_response.json()

    response = client.delete(f"/workspace/concepts/{first['id']}", headers=OWNER)
    assert response.status_code == 204
    changes = json.loads(response.headers["X-Workspace-Changes"])
    assert changes["concepts"] and changes["entries"] and diagram["id"] in changes["diagram_ids"]
    assert client.get(f"/concepts/{first['id']}").status_code == 404
    assert [item["id"] for item in client.get("/concepts").json()] == [second["id"]]
    assert client.get("/relationships").json() == []
    assert client.get(f"/graph/{first['id']}").status_code == 404
    assert client.get(f"/graph/{second['id']}").json()["relationships"] == []
    assert all(item["id"] != entry_id for item in client.get("/knowledge").json())
    assert client.get("/search?q=Hidden").json() == []
    assert client.get("/workspace/search?q=Hidden").json() == []
    assert all(item["id"] != question["id"] for item in client.get("/questions").json())
    assert db_session.query(models.Relationship).execution_options(include_deleted=True).filter_by(id=relation["id"]).count() == 1
    assert db_session.query(models.KnowledgeEntry).execution_options(include_deleted=True).filter_by(id=entry_id).count() == 1
    saved = client.get(f"/flowcharts/{diagram['id']}").json()["nodes"][0]
    assert saved["id"] == step["id"] and saved["concept_id"] == first["id"] and saved["concept_name"] is None
    assert client.patch(f"/flow-nodes/{step['id']}", json={"label": "Still editable", "concept_id": first["id"]}).status_code == 200
    assert client.post(f"/flowcharts/{diagram['id']}/nodes", json={"label": "New reference", "concept_id": first["id"]}).status_code == 400

    batch = next(item for item in client.get("/workspace/trash").json() if item["kind"] == "concept")
    assert batch["counts"] == {"concepts": 1}
    assert client.post(f"/workspace/trash/{batch['id']}/restore", headers=OWNER).status_code == 200
    assert client.get(f"/concepts/{first['id']}").json()["id"] == first["id"]
    assert client.get("/relationships").json()[0]["id"] == relation["id"]
    assert next(item for item in client.get("/knowledge").json() if item["id"] == entry_id)["sort_order"] == 3
    assert client.get(f"/flowcharts/{diagram['id']}").json()["nodes"][0]["concept_name"] == first["name"]
    assert any(item["id"] == question["id"] for item in client.get("/questions").json())


def test_concept_trash_undo_redo_and_double_trash(client):
    concept = make_concept(client, "Undo concept")
    response = client.delete(f"/workspace/concepts/{concept['id']}", headers=OWNER)
    action = response.headers["X-Workspace-Action"]
    assert client.delete(f"/workspace/concepts/{concept['id']}", headers=OWNER).status_code == 404
    assert client.post(f"/workspace/history/{action}/undo", headers=OWNER).status_code == 200
    assert client.get(f"/concepts/{concept['id']}").status_code == 200
    assert client.post(f"/workspace/history/{action}/redo", headers=OWNER).status_code == 200
    assert client.get(f"/concepts/{concept['id']}").status_code == 404
    assert client.delete("/workspace/concepts/99999", headers=OWNER).status_code == 404


def test_personal_graph_references_are_hidden_not_deleted(client):
    first, second = make_concept(client, "Root"), make_concept(client, "Hide me")
    view = client.post("/graph-views", json={"root_concept_id": first["id"], "name": "Personal"}).json()
    a = client.post(f"/graph-views/{view['id']}/nodes", json={"concept_id": first["id"], "label": "A"}).json()
    b = client.post(f"/graph-views/{view['id']}/nodes", json={"concept_id": second["id"], "label": "B"}).json()
    edge = client.post(f"/graph-views/{view['id']}/edges", json={"source_view_node_id": a["id"], "target_view_node_id": b["id"]}).json()
    client.delete(f"/workspace/concepts/{second['id']}", headers=OWNER)
    detail = client.get(f"/graph-views/{view['id']}").json()
    assert [item["id"] for item in detail["nodes"]] == [a["id"]]
    assert detail["edges"] == []
    batch = client.get("/workspace/trash").json()[0]["id"]
    client.post(f"/workspace/trash/{batch}/restore", headers=OWNER)
    restored = client.get(f"/graph-views/{view['id']}").json()
    assert {item["id"] for item in restored["nodes"]} == {a["id"], b["id"]}
    assert restored["edges"][0]["id"] == edge["id"]
    client.delete(f"/workspace/concepts/{first['id']}", headers=OWNER)
    assert client.get(f"/graph-views/{view['id']}").status_code == 404
    assert client.get(f"/graph-views?root_concept_id={first['id']}").json() == []
    assert client.patch(f"/graph-view-nodes/{a['id']}", json={"label": "Cannot edit hidden view"}).status_code == 404


@pytest.mark.parametrize("concept_first", [False, True])
def test_folder_and_concept_trash_remain_independent(client, db_session, concept_first):
    concept = make_concept(client, "Keep hidden")
    folder = client.post("/knowledge", json={"name": "Folder"}).json()
    db_session.add(models.KnowledgeEntry(parent_id=folder["id"], name=concept["name"], entry_type="concept", concept_id=concept["id"], sort_order=0))
    db_session.commit()
    if concept_first:
        client.delete(f"/workspace/concepts/{concept['id']}", headers=OWNER)
    assert client.delete(f"/knowledge/{folder['id']}", headers=OWNER).status_code == 204
    folder_batch = next(item["id"] for item in client.get("/workspace/trash").json() if item["kind"] == "folder")
    if not concept_first:
        client.delete(f"/workspace/concepts/{concept['id']}", headers=OWNER)
    concept_batch = next(item["id"] for item in client.get("/workspace/trash").json() if item["kind"] == "concept")
    if concept_first:
        assert client.post(f"/workspace/trash/{concept_batch}/restore", headers=OWNER).status_code == 200
        assert client.get("/knowledge").json() == []
        assert client.post(f"/workspace/trash/{folder_batch}/restore", headers=OWNER).status_code == 200
    else:
        assert client.post(f"/workspace/trash/{folder_batch}/restore", headers=OWNER).status_code == 200
        assert [item["entry_type"] for item in client.get("/knowledge").json()] == ["folder"]
        assert client.post(f"/workspace/trash/{concept_batch}/restore", headers=OWNER).status_code == 200
    assert len(client.get("/knowledge").json()) == 2


def test_startup_does_not_reseed_when_every_concept_is_in_trash(client, db_session):
    concept = make_concept(client, "Only concept")
    client.delete(f"/workspace/concepts/{concept['id']}", headers=OWNER)
    seed_database(db_session)
    assert db_session.query(models.Concept).execution_options(include_deleted=True).count() == 1
    assert client.get("/concepts").json() == []


def test_existing_concept_migration_is_additive_and_repeatable(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'concepts-before.db'}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE concepts (id INTEGER PRIMARY KEY, name TEXT)"))
        connection.execute(text("INSERT INTO concepts (id,name) VALUES (73,'Original concept')"))
    run_migrations(engine)
    run_migrations(engine)
    with engine.connect() as connection:
        assert connection.execute(text("SELECT id,name,deleted_at,trash_batch_id FROM concepts")).one() == (73, "Original concept", None, None)
