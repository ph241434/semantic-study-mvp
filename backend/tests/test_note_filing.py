"""Journal notes are filed into Files by the concepts they share, and stay in the Journal by date too."""

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from tests.test_placement import OWNER, b, concept, file_of, folder, move


def note_citing(client: TestClient, name: str, *concept_ids: int) -> dict:
    created = client.post("/notes", json={"name": name}, headers=OWNER).json()
    blocks = [b(f"l{index}", f"About [[c:{concept_id}]]", style="text") for index, concept_id in enumerate(concept_ids)]
    assert client.patch(f"/notes/{created['id']}", json={"blocks": blocks}, headers=OWNER).status_code == 200
    return created


def place(client: TestClient, note_id: int, **params) -> dict:
    response = client.post(f"/notes/{note_id}/place", params=params, headers=OWNER)
    assert response.status_code == 200, response.text
    return {**response.json(), "action": response.headers.get("X-Workspace-Action")}


def test_a_note_goes_to_the_folder_most_of_its_concepts_share_and_stays_in_the_journal(client: TestClient):
    graphs = folder(client, "Graphs")
    dijkstra, bfs, heap = concept(client, "Dijkstra"), concept(client, "BFS"), concept(client, "Heap")
    for item in (dijkstra, bfs, heap):
        move(client, item["id"], graphs["id"])
    note = note_citing(client, "Shortest paths lecture", dijkstra["id"], bfs["id"], heap["id"])

    placed = place(client, note["id"])
    assert (placed["note"]["folder_id"], placed["folder_name"]) == (graphs["id"], "Graphs")
    assert placed["notice"] == "Filed “Shortest paths lecture” in Graphs · Ctrl+Z to undo"
    assert note["id"] in [item["id"] for item in client.get("/notes", params={"offset": 0, "limit": 60}).json()]  # still in the Journal
    assert [item["id"] for item in client.get("/notes", params={"files": True}).json()] == [note["id"]]
    assert place(client, note["id"])["notice"] is None  # already there


def test_the_most_specific_folder_holding_most_of_them_wins(client: TestClient):
    algorithms = folder(client, "Algorithms")
    graphs, dp = folder(client, "Graphs", algorithms["id"]), folder(client, "Dynamic programming", algorithms["id"])
    a, c, d, e = (concept(client, name) for name in ("Dijkstra", "BFS", "Knapsack", "Edit distance"))
    move(client, a["id"], graphs["id"]); move(client, c["id"], graphs["id"])
    move(client, d["id"], dp["id"]); move(client, e["id"], dp["id"])
    # Two graph concepts and two DP ones: only Algorithms holds most of them.
    assert place(client, note_citing(client, "Exam review", a["id"], c["id"], d["id"], e["id"])["id"])["folder_name"] == "Algorithms"
    # Two of its three concepts in Graphs: Graphs, the most specific folder holding most of them.
    assert place(client, note_citing(client, "Graph day", a["id"], c["id"], d["id"])["id"])["folder_name"] == "Graphs"


def test_concepts_further_apart_than_one_folder_up_leave_the_note_unsorted(client: TestClient):
    courses = folder(client, "Courses")
    graphs = folder(client, "Graphs", folder(client, "Algorithms", courses["id"])["id"])
    crypto = folder(client, "Cryptography", folder(client, "Security", courses["id"])["id"])
    dijkstra, rsa = concept(client, "Dijkstra"), concept(client, "RSA")
    move(client, dijkstra["id"], graphs["id"]); move(client, rsa["id"], crypto["id"])
    # Both are under Courses, but two levels down: too broad to say what the note is about.
    assert place(client, note_citing(client, "Interview prep", dijkstra["id"], rsa["id"])["id"])["note"]["folder_id"] is None


def test_unsure_notes_stay_unsorted(client: TestClient):
    graphs, security = folder(client, "Graphs"), folder(client, "Security")
    a, c = concept(client, "Dijkstra"), concept(client, "AES")
    move(client, a["id"], graphs["id"]); move(client, c["id"], security["id"])
    one = note_citing(client, "Quick thought", a["id"])
    spread = note_citing(client, "Mixed day", a["id"], c["id"])
    nothing = client.post("/notes", json={"name": "Groceries"}, headers=OWNER).json()
    for item in (one, spread, nothing):
        assert place(client, item["id"])["note"]["folder_id"] is None
    # Files lists the unsorted notes linking several concepts; one mentioning one concept, or none, stays in the Journal.
    assert {item["id"] for item in client.get("/notes", params={"files": True}).json()} == {spread["id"]}


def test_concepts_only_in_the_inbox_get_a_folder_named_after_the_most_connected(client: TestClient):
    heap = concept(client, "Heap")
    sift = concept(client, "Sift down", relation={"type": "PART_OF", "target_id": heap["id"]})
    insert = concept(client, "Heap insert", relation={"type": "PART_OF", "target_id": heap["id"]})
    for item in (heap, sift, insert):
        assert file_of(client, item["id"])["parent_id"] is not None
    inbox = next(entry for entry in client.get("/knowledge").json() if entry["name"] == "Inbox")
    for item in (heap, sift, insert):
        move(client, item["id"], inbox["id"])

    # Filing those concepts made a "Heap" folder for them already; it goes, so the note's own placement makes one.
    old = next(entry for entry in client.get("/knowledge").json() if entry["entry_type"] == "folder" and entry["name"] == "Heap")
    assert client.delete(f"/knowledge/{old['id']}", headers=OWNER).status_code in (200, 204)
    note = note_citing(client, "Heaps", heap["id"], sift["id"], insert["id"])

    placed = place(client, note["id"])
    assert placed["folder_name"] == "Heap"
    made = next(entry for entry in client.get("/knowledge").json() if entry["entry_type"] == "folder" and entry["name"] == "Heap")
    assert made["parent_id"] is None and placed["note"]["folder_id"] == made["id"]
    assert {file_of(client, item["id"])["parent_id"] for item in (heap, sift, insert)} == {made["id"]}  # they moved too
    assert client.post(f"/workspace/history/{placed['action']}/undo", headers=OWNER).status_code == 200  # one undo step
    assert not any(entry["name"] == "Heap" and entry["entry_type"] == "folder" for entry in client.get("/knowledge").json())
    assert client.get(f"/notes/{note['id']}").json()["folder_id"] is None
    assert {file_of(client, item["id"])["parent_id"] for item in (heap, sift, insert)} == {inbox["id"]}


def test_moved_by_hand_until_sorted_automatically_again(client: TestClient):
    graphs, mine = folder(client, "Graphs"), folder(client, "My picks")
    a, c = concept(client, "Dijkstra"), concept(client, "BFS")
    move(client, a["id"], graphs["id"]); move(client, c["id"], graphs["id"])
    note = note_citing(client, "Search", a["id"], c["id"])
    client.post(f"/notes/{note['id']}/move", json={"folder_id": mine["id"], "position": None}, headers=OWNER)
    assert place(client, note["id"])["note"]["folder_id"] == mine["id"]
    again = place(client, note["id"], again=True)
    assert (again["note"]["folder_id"], again["note"]["filed_by_hand"]) == (graphs["id"], False)


def test_startup_files_existing_notes(client: TestClient, db_session: Session):
    from app.note_filing import place_all_notes

    graphs = folder(client, "Graphs")
    a, c = concept(client, "Dijkstra"), concept(client, "BFS")
    move(client, a["id"], graphs["id"]); move(client, c["id"], graphs["id"])
    note = note_citing(client, "Old note", a["id"], c["id"])
    assert place_all_notes(db_session) is True
    assert place_all_notes(db_session) is False  # nothing left to do
    assert client.get(f"/notes/{note['id']}").json()["folder_id"] == graphs["id"]
