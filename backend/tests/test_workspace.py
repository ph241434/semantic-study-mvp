from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session
import pytest

from app import models
from app.migrations import run_migrations
from app.database import get_db
from app.main import app


OWNER = {"X-Workspace-Session": "workspace-test"}


def chart(client, name="Example", folder_id=None):
    return client.post("/flowcharts", json={"name": name, "folder_id": folder_id}).json()


def node(client, chart_id, name="Step", **extra):
    return client.post(f"/flowcharts/{chart_id}/nodes", json={"label": name, **extra}).json()


def test_session_history_groups_creation_and_name_and_redoes_same_id(client):
    response = client.post("/knowledge", json={"name": "New folder"}, headers=OWNER)
    assert response.status_code == 201
    item_id, action_id = response.json()["id"], response.headers["X-Workspace-Action"]
    renamed = client.patch(f"/knowledge/{item_id}", json={"name": "Named"}, headers={**OWNER, "X-Workspace-Group": action_id})
    assert renamed.headers["X-Workspace-Action"] == action_id
    assert client.post(f"/workspace/history/{action_id}/undo", headers=OWNER).status_code == 200
    assert client.get("/knowledge").json() == []
    assert len(client.get("/workspace/trash").json()) == 1
    assert client.post(f"/workspace/history/{action_id}/redo", headers=OWNER).status_code == 200
    assert client.get("/knowledge").json()[0]["name"] == "Named"
    assert client.get("/knowledge").json()[0]["id"] == item_id
    assert client.get("/workspace/trash").json() == []


def test_undo_is_session_scoped_and_conflicts_preserve_newer_changes(client):
    response = client.post("/knowledge", json={"name": "Original"}, headers=OWNER)
    item_id, action_id = response.json()["id"], response.headers["X-Workspace-Action"]
    assert client.post(f"/workspace/history/{action_id}/undo", headers={"X-Workspace-Session": "other"}).status_code == 404
    client.patch(f"/knowledge/{item_id}", json={"name": "Changed elsewhere"})
    assert client.post(f"/workspace/history/{action_id}/undo", headers=OWNER).status_code == 409
    assert client.get("/knowledge").json()[0]["name"] == "Changed elsewhere"


def test_failed_actions_do_not_enter_history_and_new_action_invalidates_redo(client, db_session):
    response = client.post("/knowledge", json={"name": "Original"}, headers=OWNER)
    action_id = response.headers["X-Workspace-Action"]
    assert client.post("/knowledge", json={"name": "Invalid", "parent_id": 9999}, headers=OWNER).status_code == 400
    assert db_session.query(models.WorkspaceAction).count() == 1
    assert client.post(f"/workspace/history/{action_id}/undo", headers=OWNER).status_code == 200
    client.post("/knowledge", json={"name": "New action"}, headers=OWNER)
    assert client.post(f"/workspace/history/{action_id}/redo", headers=OWNER).status_code == 409


def test_node_trash_restores_incident_edges_and_preserves_concepts(client, db_session):
    concept = client.post("/concepts", json={"name": "Shared", "concept_type": "concept"}).json()
    diagram = chart(client)
    first = node(client, diagram["id"], "First", concept_id=concept["id"])
    second = node(client, diagram["id"], "Second")
    edge = client.post(f"/flowcharts/{diagram['id']}/edges", json={"source_node_id": first["id"], "target_node_id": second["id"]}).json()
    response = client.delete(f"/flow-nodes/{first['id']}", headers=OWNER)
    assert response.status_code == 204
    detail = client.get(f"/flowcharts/{diagram['id']}").json()
    assert len(detail["nodes"]) == 1 and detail["edges"] == []
    batch = client.get("/workspace/trash").json()[0]
    assert batch["counts"] == {"flow_nodes": 1, "flow_edges": 1}
    assert client.post(f"/workspace/trash/{batch['id']}/restore", headers=OWNER).status_code == 200
    restored = client.get(f"/flowcharts/{diagram['id']}").json()
    assert {item["id"] for item in restored["nodes"]} == {first["id"], second["id"]}
    assert restored["edges"][0]["id"] == edge["id"]
    assert db_session.query(models.Concept).count() == 1


def test_folder_trash_is_a_batch_and_keeps_external_detail_links(client):
    folder = client.post("/knowledge", json={"name": "Folder"}).json()
    nested = client.post("/knowledge", json={"name": "Nested", "parent_id": folder["id"]}).json()
    inside = chart(client, "Inside", nested["id"])
    outside = chart(client, "Outside")
    opener = node(client, outside["id"], "Open detail", child_flowchart_id=inside["id"])
    node(client, inside["id"])
    assert client.delete(f"/knowledge/{folder['id']}", headers=OWNER).status_code == 204
    assert client.get("/knowledge").json() == []
    assert [item["id"] for item in client.get("/flowcharts").json()] == [outside["id"]]
    detail = client.get(f"/flowcharts/{outside['id']}").json()["nodes"][0]
    assert detail["child_flowchart_id"] == inside["id"]
    assert detail["child_flowchart_deleted"] is True
    batch = client.get("/workspace/trash").json()[0]
    assert client.post(f"/workspace/trash/{batch['id']}/restore", headers=OWNER).status_code == 200
    detail = client.get(f"/flowcharts/{outside['id']}").json()["nodes"][0]
    assert detail["id"] == opener["id"] and detail["child_flowchart_deleted"] is False
    assert len(client.get("/knowledge").json()) == 2


def test_restore_falls_back_to_root_and_missing_endpoints_block_atomically(client):
    folder = client.post("/knowledge", json={"name": "Folder"}).json()
    diagram = chart(client, folder_id=folder["id"])
    client.delete(f"/flowcharts/{diagram['id']}")
    chart_batch = client.get("/workspace/trash").json()[0]["id"]
    client.delete(f"/knowledge/{folder['id']}")
    response = client.post(f"/workspace/trash/{chart_batch}/restore")
    assert response.status_code == 200 and response.json()["notice"]
    assert client.get("/flowcharts").json()[0]["folder_id"] is None
    first, second = node(client, diagram["id"], "A"), node(client, diagram["id"], "B")
    client.post(f"/flowcharts/{diagram['id']}/edges", json={"source_node_id": first["id"], "target_node_id": second["id"]})
    client.delete(f"/flow-nodes/{first['id']}")
    first_batch = client.get("/workspace/trash").json()[0]["id"]
    client.delete(f"/flow-nodes/{second['id']}")
    assert client.post(f"/workspace/trash/{first_batch}/restore").status_code == 409
    assert client.get(f"/flowcharts/{diagram['id']}").json()["nodes"] == []


def test_workspace_search_all_kinds_paths_and_trashed_exclusion(client):
    folder = client.post("/knowledge", json={"name": "Find folder"}).json()
    diagram = chart(client, "Find diagram", folder["id"])
    first = node(client, diagram["id"], "Find step")
    client.post("/concepts", json={"name": "Find concept", "concept_type": "concept"})
    results = client.get("/workspace/search?q=find").json()
    assert {result["kind"] for result in results} == {"folder", "flowchart", "node", "concept"}
    result = next(item for item in results if item["kind"] == "node")
    assert result["node_id"] == first["id"] and result["flowchart_id"] == diagram["id"]
    assert [part["name"] for part in result["path"]] == ["Find folder", "Find diagram"]
    assert all("kind" not in item for item in client.get("/search?q=find").json())
    client.delete(f"/knowledge/{folder['id']}")
    assert [result["kind"] for result in client.get("/workspace/search?q=find").json()] == ["concept"]


def test_detailed_flowchart_creation_and_link_is_one_reversible_action(client):
    diagram = chart(client)
    first = node(client, diagram["id"])
    response = client.post(f"/flow-nodes/{first['id']}/detail", headers=OWNER)
    assert response.status_code == 201
    child_id, action_id = response.json()["id"], response.headers["X-Workspace-Action"]
    assert client.post(f"/workspace/history/{action_id}/undo", headers=OWNER).status_code == 200
    assert client.get(f"/flowcharts/{child_id}").status_code == 404
    assert client.get(f"/flowcharts/{diagram['id']}").json()["nodes"][0]["child_flowchart_id"] is None
    assert client.post(f"/workspace/history/{action_id}/redo", headers=OWNER).status_code == 200
    assert client.get(f"/flowcharts/{diagram['id']}").json()["nodes"][0]["child_flowchart_id"] == child_id


def test_recovery_migration_is_additive_and_idempotent(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE flowcharts (id INTEGER PRIMARY KEY, name TEXT, folder_id INTEGER, sort_order INTEGER DEFAULT 0)"))
        connection.execute(text("INSERT INTO flowcharts (id,name) VALUES (42,'Original')"))
        connection.execute(text("CREATE TABLE flow_nodes (id INTEGER PRIMARY KEY, flowchart_id INTEGER, child_flowchart_id INTEGER)"))
        connection.execute(text("CREATE TABLE flow_edges (id INTEGER PRIMARY KEY)"))
        connection.execute(text("CREATE TABLE knowledge_entries (id INTEGER PRIMARY KEY, parent_id INTEGER)"))
    run_migrations(engine)
    run_migrations(engine)
    with engine.connect() as connection:
        assert connection.execute(text("SELECT id,name,deleted_at,trash_batch_id FROM flowcharts")).one() == (42, "Original", None, None)


def test_undo_move_restores_sibling_order_and_node_positions(client):
    first = client.post('/knowledge', json={'name': 'First'}).json()
    second = client.post('/knowledge', json={'name': 'Second'}).json()
    third = client.post('/knowledge', json={'name': 'Third'}).json()
    before = client.get('/knowledge').json()
    response = client.post(f"/knowledge/{third['id']}/move", json={'parent_id': None, 'position': 0}, headers=OWNER)
    action = response.headers['X-Workspace-Action']
    assert [item['id'] for item in client.get('/knowledge').json()] == [third['id'], first['id'], second['id']]
    assert client.post(f'/workspace/history/{action}/undo', headers=OWNER).status_code == 200
    assert client.get('/knowledge').json() == before
    assert client.post(f'/workspace/history/{action}/redo', headers=OWNER).status_code == 200
    diagram = chart(client)
    step = node(client, diagram['id'], x=12, y=34)
    moved = client.patch(f"/flow-nodes/{step['id']}", json={'x': 95, 'y': -20}, headers=OWNER)
    action = moved.headers['X-Workspace-Action']
    assert client.post(f'/workspace/history/{action}/undo', headers=OWNER).status_code == 200
    saved = client.get(f"/flowcharts/{diagram['id']}").json()['nodes'][0]
    assert (saved['x'], saved['y']) == (12, 34)
    assert client.post(f'/workspace/history/{action}/redo', headers=OWNER).status_code == 200
    saved = client.get(f"/flowcharts/{diagram['id']}").json()['nodes'][0]
    assert (saved['x'], saved['y']) == (95, -20)


def test_reorganize_and_deleted_connections_are_reversible(client):
    diagram = chart(client)
    first, second = node(client, diagram['id'], x=91, y=42), node(client, diagram['id'])
    response = client.post(f"/flowcharts/{diagram['id']}/reorganize", headers=OWNER)
    action = response.headers['X-Workspace-Action']
    assert client.post(f'/workspace/history/{action}/undo', headers=OWNER).status_code == 200
    assert client.get(f"/flowcharts/{diagram['id']}").json()['nodes'][0]['x'] == 91
    edge = client.post(f"/flowcharts/{diagram['id']}/edges", json={'source_node_id': first['id'], 'target_node_id': second['id']}).json()
    response = client.delete(f"/flow-edges/{edge['id']}", headers=OWNER)
    action = response.headers['X-Workspace-Action']
    assert client.post(f'/workspace/history/{action}/undo', headers=OWNER).status_code == 200
    assert client.get(f"/flowcharts/{diagram['id']}").json()['edges'][0]['id'] == edge['id']
    client.patch(f"/flow-edges/{edge['id']}", json={'label': 'Newer edit'})
    assert client.post(f'/workspace/history/{action}/redo', headers=OWNER).status_code == 409
    assert client.get(f"/flowcharts/{diagram['id']}").json()['edges'][0]['label'] == 'Newer edit'


def test_trash_survives_new_database_sessions_and_restores_same_ids(client, db_session):
    diagram = chart(client)
    step = node(client, diagram['id'])
    client.delete(f"/flowcharts/{diagram['id']}")
    batch_id = client.get('/workspace/trash').json()[0]['id']
    def restarted_db():
        with Session(db_session.bind) as session:
            yield session
    app.dependency_overrides[get_db] = restarted_db
    assert client.get('/workspace/trash').json()[0]['id'] == batch_id
    assert client.get(f"/flowcharts/{diagram['id']}").status_code == 404
    assert client.post(f'/workspace/trash/{batch_id}/restore', headers=OWNER).status_code == 200
    assert client.get(f"/flowcharts/{diagram['id']}").json()['nodes'][0]['id'] == step['id']


def test_history_failure_rolls_back_the_edit_atomically(client, db_session, monkeypatch):
    flush = db_session.flush
    def fail_history(*args, **kwargs):
        if any(isinstance(item, models.WorkspaceAction) for item in db_session.new):
            raise RuntimeError('Simulated history storage failure')
        return flush(*args, **kwargs)
    monkeypatch.setattr(db_session, 'flush', fail_history)
    with pytest.raises(RuntimeError, match='Simulated history'):
        client.post('/knowledge', json={'name': 'Must roll back'}, headers=OWNER)
    monkeypatch.setattr(db_session, 'flush', flush)
    assert client.get('/knowledge').json() == []
    assert db_session.query(models.WorkspaceAction).count() == 0


def test_history_limit_and_unrelated_concept_edits(client, db_session):
    item = client.post('/knowledge', json={'name': 'Start'}, headers=OWNER).json()
    for index in range(101):
        client.patch(f"/knowledge/{item['id']}", json={'name': f'Name {index}'}, headers=OWNER)
    assert db_session.query(models.WorkspaceAction).filter_by(state='applied').count() == 100
    before = db_session.query(models.WorkspaceAction).count()
    response = client.post('/concepts', json={'name': 'Outside history', 'concept_type': 'concept'}, headers=OWNER)
    assert 'X-Workspace-Action' not in response.headers
    assert db_session.query(models.WorkspaceAction).count() == before
