import json

from app import models


OWNER = {"X-Workspace-Session": "concept-organization"}


def concept(client, name):
    response = client.post("/concepts", json={"name": name, "concept_type": "concept"})
    assert response.status_code == 201
    return response.json()


def folder(client, name):
    return client.post("/knowledge", json={"name": name}).json()


def file_entry(db, concept_id, parent_id, name, order=0):
    entry = models.KnowledgeEntry(concept_id=concept_id, parent_id=parent_id, name=name, entry_type="concept", sort_order=order)
    db.add(entry)
    db.commit()
    return entry.id


def test_rename_updates_shared_name_and_all_files_atomically_with_undo(client, db_session):
    shared, related = concept(client, "Original"), concept(client, "Related")
    active, deleted = folder(client, "Active"), folder(client, "Deleted")
    first = file_entry(db_session, shared["id"], active["id"], "Old alias", 5)
    second = file_entry(db_session, shared["id"], deleted["id"], "Other alias", 8)
    client.delete(f"/knowledge/{deleted['id']}")
    relationship = client.post("/relationships", json={"source_concept_id": shared["id"], "target_concept_id": related["id"], "relationship_type": "USES"}).json()
    chart = client.post("/flowcharts", json={"name": "Chart"}).json()
    step = client.post(f"/flowcharts/{chart['id']}/nodes", json={"label": "My step label", "concept_id": shared["id"], "x": 12, "y": 34}).json()
    response = client.patch(f"/workspace/concepts/{shared['id']}", json={"name": "  Renamed  "}, headers=OWNER)
    assert response.status_code == 200 and response.json()["name"] == "Renamed"
    changes = json.loads(response.headers["X-Workspace-Changes"])
    assert changes["concepts"] and changes["entries"] and chart["id"] in changes["diagram_ids"]
    assert client.get("/relationships").json()[0]["id"] == relationship["id"]
    assert client.get("/relationships").json()[0]["source_name"] == "Renamed"
    saved = client.get(f"/flowcharts/{chart['id']}").json()["nodes"][0]
    assert (saved["id"], saved["label"], saved["x"], saved["y"], saved["concept_name"]) == (step["id"], "My step label", 12, 34, "Renamed")
    raw = {row.id: row.name for row in db_session.query(models.KnowledgeEntry).execution_options(include_deleted=True)}
    assert raw[first] == raw[second] == "Renamed"
    action = response.headers["X-Workspace-Action"]
    assert client.post(f"/workspace/history/{action}/undo", headers=OWNER).status_code == 200
    raw = {row.id: row.name for row in db_session.query(models.KnowledgeEntry).execution_options(include_deleted=True)}
    assert raw[first] == "Old alias" and raw[second] == "Other alias"
    assert client.get(f"/concepts/{shared['id']}").json()["name"] == "Original"
    assert client.post(f"/workspace/history/{action}/redo", headers=OWNER).status_code == 200
    assert client.get(f"/concepts/{shared['id']}").json()["name"] == "Renamed"


def test_rename_rejects_duplicates_blank_names_and_missing_concepts_without_history(client, db_session):
    shared, duplicate = concept(client, "Keep"), concept(client, "Taken")
    for payload, status in [({"name": "Taken"}, 409), ({"name": "   "}, 422), ({"name": ""}, 422), ({"name": "x" * 141}, 422), ({"name": "New", "description": "Not a rename"}, 422)]:
        assert client.patch(f"/workspace/concepts/{shared['id']}", json=payload, headers=OWNER).status_code == status
    assert db_session.query(models.WorkspaceAction).count() == 0
    same = client.patch(f"/workspace/concepts/{shared['id']}", json={"name": "Keep"}, headers=OWNER)
    assert "X-Workspace-Action" not in same.headers
    client.delete(f"/workspace/concepts/{duplicate['id']}")
    assert client.patch(f"/workspace/concepts/{duplicate['id']}", json={"name": "Hidden"}, headers=OWNER).status_code == 404
    assert client.patch("/workspace/concepts/99999", json={"name": "Missing"}, headers=OWNER).status_code == 404
    assert client.get(f"/concepts/{shared['id']}").json()["name"] == "Keep"
    # The one in Trash doesn't hold on to its name.
    assert client.patch(f"/workspace/concepts/{shared['id']}", json={"name": "Taken"}, headers=OWNER).json()["name"] == "Taken"


def test_move_changes_only_the_chosen_file_and_preserves_sibling_order(client, db_session):
    shared = concept(client, "Shared")
    a, b, c = folder(client, "A"), folder(client, "B"), folder(client, "C")
    first = file_entry(db_session, shared["id"], a["id"], "Shared", 3)
    second = file_entry(db_session, shared["id"], b["id"], "Shared", 5)
    sibling = file_entry(db_session, shared["id"], c["id"], "Already here", 7)
    original = client.get("/knowledge").json()
    response = client.post(f"/workspace/concepts/{shared['id']}/move", json={"entry_id": first, "folder_id": c["id"]}, headers=OWNER)
    assert response.status_code == 200
    assert (response.json()["id"], response.json()["parent_id"], response.json()["sort_order"]) == (first, c["id"], 8)
    after = {item["id"]: item for item in client.get("/knowledge").json()}
    before = {item["id"]: item for item in original}
    assert after[second] == before[second] and after[sibling] == before[sibling]
    changes = json.loads(response.headers["X-Workspace-Changes"])
    assert changes["diagram_ids"] == [] and changes["entries"]
    action = response.headers["X-Workspace-Action"]
    assert client.post(f"/workspace/history/{action}/undo", headers=OWNER).status_code == 200
    assert client.get("/knowledge").json() == original
    assert client.post(f"/workspace/history/{action}/redo", headers=OWNER).status_code == 200
    assert next(item for item in client.get("/knowledge").json() if item["id"] == first)["parent_id"] == c["id"]
    root = client.post(f"/workspace/concepts/{shared['id']}/move", json={"entry_id": first, "folder_id": None}, headers=OWNER)
    assert root.status_code == 200 and root.json()["parent_id"] is None
    same = client.post(f"/workspace/concepts/{shared['id']}/move", json={"entry_id": first, "folder_id": None}, headers=OWNER)
    assert "X-Workspace-Action" not in same.headers


def test_library_only_concept_gets_a_file_without_removing_it_from_the_library(client):
    shared = concept(client, "Library only")
    destination = folder(client, "Destination")
    response = client.post(f"/workspace/concepts/{shared['id']}/move", json={"folder_id": destination["id"]}, headers=OWNER)
    assert response.status_code == 200 and response.json()["concept_id"] == shared["id"]
    entry_id, action = response.json()["id"], response.headers["X-Workspace-Action"]
    assert client.post(f"/workspace/history/{action}/undo", headers=OWNER).status_code == 200
    assert client.get(f"/concepts/{shared['id']}").status_code == 200
    assert all(item["id"] != entry_id for item in client.get("/knowledge").json())
    assert client.get("/workspace/trash").json()[0]["kind"] == "concept_file"
    assert client.post(f"/workspace/history/{action}/redo", headers=OWNER).status_code == 200
    assert next(item for item in client.get("/knowledge").json() if item["id"] == entry_id)["parent_id"] == destination["id"]
    assert len(client.get("/concepts").json()) == 1


def test_moves_validate_the_selected_file_and_destination_before_changing_anything(client, db_session):
    shared, other = concept(client, "Shared"), concept(client, "Other")
    a, b, deleted = folder(client, "A"), folder(client, "B"), folder(client, "Deleted")
    first = file_entry(db_session, shared["id"], a["id"], "First")
    file_entry(db_session, shared["id"], b["id"], "Second")
    wrong = file_entry(db_session, other["id"], a["id"], "Wrong concept")
    client.delete(f"/knowledge/{deleted['id']}")
    before = client.get("/knowledge").json()
    for payload, status in [({"folder_id": a["id"]}, 409), ({"entry_id": wrong, "folder_id": a["id"]}, 404), ({"entry_id": first, "folder_id": wrong}, 400), ({"entry_id": first, "folder_id": deleted["id"]}, 400), ({"entry_id": first, "folder_id": 99999}, 400)]:
        assert client.post(f"/workspace/concepts/{shared['id']}/move", json=payload, headers=OWNER).status_code == status
    assert client.get("/knowledge").json() == before
    assert db_session.query(models.WorkspaceAction).count() == 0


def test_rename_undo_does_not_overwrite_newer_semantic_edits(client):
    shared = concept(client, "Original")
    response = client.patch(f"/workspace/concepts/{shared['id']}", json={"name": "Renamed"}, headers=OWNER)
    action = response.headers["X-Workspace-Action"]
    assert client.patch(f"/concepts/{shared['id']}", json={"description": "Newer semantic edit"}).status_code == 200
    assert client.post(f"/workspace/history/{action}/undo", headers=OWNER).status_code == 409
    saved = client.get(f"/concepts/{shared['id']}").json()
    assert saved["name"] == "Renamed" and saved["description"] == "Newer semantic edit"
