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
    first = make_note(client, "  Dijkstra  ")
    second = make_note(client, "Bellman-Ford")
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
    # Notes are the Journal's drafts: none go into folders.
    folder = client.post("/knowledge", json={"name": "Algorithms"}).json()
    refused = client.post("/notes", json={"name": "Filed", "folder_id": folder["id"]})
    assert (refused.status_code, refused.json()["detail"]) == (400, "Notes live in the Journal")


def test_bullets_cannot_skip_indent_levels_and_ids_must_be_unique(client: TestClient):
    note = make_note(client)
    response = client.patch(f"/notes/{note['id']}", json={"blocks": [block("a", "x", 3), block("b", "y", 5), block("c", "z", 1)]})
    assert [item["depth"] for item in response.json()["blocks"]] == [0, 1, 1]
    duplicate = client.patch(f"/notes/{note['id']}", json={"blocks": [block("a", "x"), block("a", "y")]})
    assert duplicate.status_code == 422


def test_notes_cannot_be_moved_into_folders(client: TestClient):
    folder = client.post("/knowledge", json={"name": "Folder"}).json()
    a = make_note(client, "A")
    assert client.post(f"/notes/{a['id']}/move", json={"folder_id": folder["id"], "position": 0}).status_code == 400
    assert client.get("/notes").json()[0]["folder_id"] is None


def test_notes_use_the_shared_trash(client: TestClient):
    folder = client.post("/knowledge", json={"name": "Folder"}).json()
    loose = make_note(client, "Loose")

    assert client.delete(f"/notes/{loose['id']}", headers=OWNER).status_code == 204
    assert client.get(f"/notes/{loose['id']}").status_code == 404
    batch = client.get("/workspace/trash").json()[0]
    assert (batch["kind"], batch["name"], batch["counts"]) == ("note", "Loose", {"notes": 1})
    assert client.post(f"/workspace/trash/{batch['id']}/restore", headers=OWNER).status_code == 200
    assert client.get(f"/notes/{loose['id']}").status_code == 200

    assert client.delete(f"/knowledge/{folder['id']}", headers=OWNER).status_code == 204
    assert [item["name"] for item in client.get("/notes").json()] == ["Loose"]
    folder_batch = next(item for item in client.get("/workspace/trash").json() if item["kind"] == "folder")
    assert folder_batch["counts"] == {"knowledge_entries": 1}  # a folder holds no notes
    assert client.post(f"/workspace/trash/{folder_batch['id']}/restore", headers=OWNER).status_code == 200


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
    note = make_note(client, "Shortest paths")
    client.patch(f"/notes/{note['id']}", json={"blocks": [block("a", f"Pop from the [[c:{concept['id']}]] each round")]})

    by_title = client.get("/workspace/search", params={"q": "shortest"}).json()
    assert {"kind": "note", "id": note["id"], "title": "Shortest paths", "path": [], "rank": 1, "note_id": note["id"], "journal": True, "journal_date": None} in by_title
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
        {"note_id": lecture["id"], "note_name": "Lecture", "block_id": "a", "text": "Pop the Priority queue each round", "under": []},
        {"note_id": lecture["id"], "note_name": "Lecture", "block_id": "c", "text": "A Heap backs the Priority queue", "under": []},
    ]
    assert body["steps"] == [{"node_id": step["id"], "flowchart_id": chart["id"], "flowchart_name": "Dijkstra", "label": "Pick closest"}]

    # Trashed notes and steps stop counting as mentions.
    client.delete(f"/notes/{lecture['id']}")
    client.delete(f"/flow-nodes/{step['id']}")
    assert client.get(f"/concepts/{queue['id']}/mentions").json() | {"concept_id": 0} == {"concept_id": 0, "notes": [], "steps": [], "pages": [], "flowcharts": []}
    assert client.get("/concepts/9999/mentions").status_code == 404



def test_a_mention_brings_the_lines_written_under_it(client: TestClient):
    heap = client.post("/workspace/concepts", json={"name": "Heap"}, headers=OWNER).json()
    note = make_note(client, "Lecture")
    blocks = [block("a", f"About [[c:{heap['id']}]]"), block("b", "Sift down is O(log n)", 1), block("c", "Array layout", 2), block("d", "Next topic")]
    client.patch(f"/notes/{note['id']}", json={"blocks": blocks})
    [mention] = client.get(f"/concepts/{heap['id']}/mentions").json()["notes"]
    assert (mention["text"], mention["under"]) == ("About Heap", [[1, "Sift down is O(log n)"], [2, "Array layout"]])


def test_listings_carry_each_notes_first_line(client: TestClient):
    note = make_note(client)
    assert note["first_line"] == "" and client.get("/journal").json()[0]["first_line"] == ""
    saved = client.patch(f"/notes/{note['id']}", json={"blocks": [block("a", "  "), block("b", " Heaps, again "), block("c", "More")]}).json()
    assert saved["first_line"] == "Heaps, again"  # the save says so too, so the Journal can follow what you write
    assert client.get("/notes", params={"limit": 5}).json()[0]["first_line"] == "Heaps, again"
