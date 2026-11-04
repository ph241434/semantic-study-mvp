import json

from fastapi.testclient import TestClient


OWNER = {"X-Workspace-Session": "notes-test"}


def make_note(client: TestClient, name: str = "Notes", folder_id: int | None = None, **headers) -> dict:
    response = client.post("/notes", json={"name": name, "folder_id": folder_id}, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def block(block_id: str, text: str, depth: int = 0, collapsed: bool = False) -> dict:
    return {"id": block_id, "text": text, "depth": depth, "collapsed": collapsed}


def test_create_list_read_and_edit_a_note(client: TestClient):
    folder = client.post("/knowledge", json={"name": "Algorithms"}).json()
    first = make_note(client, "  Dijkstra  ", folder["id"])
    second = make_note(client, "Bellman-Ford", folder["id"])
    assert first["name"] == "Dijkstra" and first["blocks"] == []
    assert (first["sort_order"], second["sort_order"]) == (0, 1)
    assert [item["name"] for item in client.get("/notes").json()] == ["Dijkstra", "Bellman-Ford"]
    assert "blocks" not in client.get("/notes").json()[0]

    blocks = [block("a", "Greedy shortest paths"), block("b", "Uses a **priority queue**", 1, collapsed=True)]
    response = client.patch(f"/notes/{first['id']}", json={"blocks": blocks, "name": "Dijkstra's algorithm"})
    assert response.status_code == 200, response.text
    assert client.get(f"/notes/{first['id']}").json()["blocks"] == blocks
    assert client.get(f"/notes/{first['id']}").json()["name"] == "Dijkstra's algorithm"
    assert client.get("/notes/9999").status_code == 404
    assert client.post("/notes", json={"name": "Bad", "folder_id": 9999}).status_code == 400


def test_bullets_cannot_skip_indent_levels_and_ids_must_be_unique(client: TestClient):
    note = make_note(client)
    response = client.patch(f"/notes/{note['id']}", json={"blocks": [block("a", "x", 3), block("b", "y", 5), block("c", "z", 1)]})
    assert [item["depth"] for item in response.json()["blocks"]] == [0, 1, 1]
    duplicate = client.patch(f"/notes/{note['id']}", json={"blocks": [block("a", "x"), block("a", "y")]})
    assert duplicate.status_code == 422


def test_move_reorders_within_the_destination_folder(client: TestClient):
    folder = client.post("/knowledge", json={"name": "Folder"}).json()
    a, b = make_note(client, "A"), make_note(client, "B")
    inside = make_note(client, "Inside", folder["id"])
    moved = client.post(f"/notes/{b['id']}/move", json={"folder_id": folder["id"], "position": 0})
    assert moved.status_code == 200, moved.text
    listing = {item["name"]: item for item in client.get("/notes").json()}
    assert (listing["B"]["folder_id"], listing["B"]["sort_order"], listing["Inside"]["sort_order"]) == (folder["id"], 0, 1)
    assert listing["A"]["folder_id"] is None and inside["id"] != a["id"]
    assert client.post(f"/notes/{a['id']}/move", json={"folder_id": 9999}).status_code == 400


def test_notes_use_the_shared_trash_and_follow_their_folder(client: TestClient):
    folder = client.post("/knowledge", json={"name": "Folder"}).json()
    loose = make_note(client, "Loose")
    filed = make_note(client, "Filed", folder["id"])

    assert client.delete(f"/notes/{loose['id']}", headers=OWNER).status_code == 204
    assert client.get(f"/notes/{loose['id']}").status_code == 404
    batch = client.get("/workspace/trash").json()[0]
    assert (batch["kind"], batch["name"], batch["counts"]) == ("note", "Loose", {"notes": 1})
    assert client.post(f"/workspace/trash/{batch['id']}/restore", headers=OWNER).status_code == 200
    assert client.get(f"/notes/{loose['id']}").status_code == 200

    assert client.delete(f"/knowledge/{folder['id']}", headers=OWNER).status_code == 204
    assert [item["name"] for item in client.get("/notes").json()] == ["Loose"]
    folder_batch = next(item for item in client.get("/workspace/trash").json() if item["kind"] == "folder")
    assert folder_batch["counts"] == {"knowledge_entries": 1, "notes": 1}
    assert client.post(f"/workspace/trash/{folder_batch['id']}/restore", headers=OWNER).status_code == 200
    assert client.get(f"/notes/{filed['id']}").json()["folder_id"] == folder["id"]


def test_note_edits_are_undoable_and_report_note_changes(client: TestClient):
    note = make_note(client, "Draft", **OWNER)
    response = client.patch(f"/notes/{note['id']}", json={"blocks": [block("a", "First thought")]}, headers=OWNER)
    action_id = response.headers["X-Workspace-Action"]
    assert json.loads(response.headers["X-Workspace-Changes"])["notes"] is True
    assert response.headers["X-Workspace-Label"] == "Edit%20note"

    # A later save in the same editing session can join the first action, so one Undo reverts the whole session.
    grouped = client.patch(
        f"/notes/{note['id']}", json={"blocks": [block("a", "First thought, refined")]},
        headers={**OWNER, "X-Workspace-Group": action_id},
    )
    assert grouped.headers["X-Workspace-Action"] == action_id

    undone = client.post(f"/workspace/history/{action_id}/undo", headers=OWNER)
    assert undone.status_code == 200 and undone.json()["changes"]["notes"] is True
    assert client.get(f"/notes/{note['id']}").json()["blocks"] == []
    assert client.post(f"/workspace/history/{action_id}/redo", headers=OWNER).status_code == 200
    assert client.get(f"/notes/{note['id']}").json()["blocks"][0]["text"] == "First thought, refined"


def test_search_finds_notes_by_title_and_content_with_concept_names(client: TestClient):
    concept = client.post("/concepts", json={"name": "Priority queue", "concept_type": "concept"}).json()
    folder = client.post("/knowledge", json={"name": "Graphs"}).json()
    note = make_note(client, "Shortest paths", folder["id"])
    client.patch(f"/notes/{note['id']}", json={"blocks": [block("a", f"Pop from the [[c:{concept['id']}]] each round")]})

    by_title = client.get("/workspace/search", params={"q": "shortest"}).json()
    assert {"kind": "note", "id": note["id"], "title": "Shortest paths", "path": [{"id": folder["id"], "name": "Graphs"}], "rank": 1, "note_id": note["id"]} in by_title
    by_content = client.get("/workspace/search", params={"q": "priority queue"}).json()
    assert any(item["kind"] == "note" and item["id"] == note["id"] for item in by_content)
    assert not any(item["kind"] == "note" for item in client.get("/workspace/search", params={"q": "c:"}).json())


def test_concept_mentions_list_linking_bullets_and_steps(client: TestClient):
    queue = client.post("/concepts", json={"name": "Priority queue", "concept_type": "concept"}).json()
    heap = client.post("/concepts", json={"name": "Heap", "concept_type": "concept"}).json()
    lecture = make_note(client, "Lecture")
    client.patch(f"/notes/{lecture['id']}", json={"blocks": [
        block("a", f"Pop the [[c:{queue['id']}]] each round"),
        block("b", "No link here"),
        block("c", f"A [[c:{heap['id']}]] backs the [[c:{queue['id']}]]", 1),
    ]})
    other = make_note(client, "Other")
    client.patch(f"/notes/{other['id']}", json={"blocks": [block("x", f"Only [[c:{heap['id']}]]")]})
    chart = client.post("/flowcharts", json={"name": "Dijkstra"}).json()
    step = client.post(f"/flowcharts/{chart['id']}/nodes", json={"label": "Pick closest", "concept_id": queue["id"]}).json()
    client.post(f"/flowcharts/{chart['id']}/nodes", json={"label": "Unrelated"})

    body = client.get(f"/concepts/{queue['id']}/mentions").json()
    assert body["notes"] == [
        {"note_id": lecture["id"], "note_name": "Lecture", "block_id": "a", "text": "Pop the Priority queue each round"},
        {"note_id": lecture["id"], "note_name": "Lecture", "block_id": "c", "text": "A Heap backs the Priority queue"},
    ]
    assert body["steps"] == [{"node_id": step["id"], "flowchart_id": chart["id"], "flowchart_name": "Dijkstra", "label": "Pick closest"}]

    # Trashed notes and steps stop counting as mentions.
    client.delete(f"/notes/{lecture['id']}")
    client.delete(f"/flow-nodes/{step['id']}")
    assert client.get(f"/concepts/{queue['id']}/mentions").json() | {"concept_id": 0} == {"concept_id": 0, "notes": [], "steps": [], "pages": []}
    assert client.get("/concepts/9999/mentions").status_code == 404
