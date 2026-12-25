import json
from urllib.parse import unquote

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import Session

from app import models
from app.migrations import ensure_journal, rename_daily_notes, military_note_times


OWNER = {"X-Workspace-Session": "journal-test"}


def b(block_id: str, text: str, depth: int = 0, kind: str | None = None) -> dict:
    block = {"id": block_id, "text": text, "depth": depth, "collapsed": False}
    return {**block, "kind": kind} if kind else block


def today(client: TestClient, day: str = "2026-11-04") -> dict:
    response = client.post("/journal/today", json={"date": day}, headers=OWNER)
    assert response.status_code == 200, response.text
    return response.json()


def write(client: TestClient, note_id: int, blocks: list[dict]) -> None:
    assert client.patch(f"/notes/{note_id}", json={"blocks": blocks}).status_code == 200


def promote(client: TestClient, note_id: int, **payload):
    return client.post(f"/notes/{note_id}/promote", json=payload, headers=OWNER)


def test_one_daily_note_per_day_and_the_journal_is_newest_first(client: TestClient):
    first = today(client)
    assert (first["name"], first["journal_date"], first["folder_id"]) == ("11/4/2026", "2026-11-04", None)
    assert today(client)["id"] == first["id"]
    yesterday = today(client, "2026-11-03")
    folder = client.post("/knowledge", json={"name": "Graphs"}).json()
    general = client.post("/notes", json={"name": "Reading list"}).json()

    journal = [item["name"] for item in client.get("/journal").json()]
    assert set(journal) == {"11/4/2026", "11/3/2026", "Reading list"}  # filed notes aren't journal entries
    assert journal.index("11/4/2026") < journal.index("11/3/2026")
    assert yesterday["id"] != first["id"] and general["journal_date"] is None


def test_send_bullets_are_saved_and_plain_bullets_stay_unchanged(client: TestClient):
    note = today(client)
    write(client, note["id"], [b("a", "Plain"), b("s", "Bellman-Ford", kind="send")])
    assert client.get(f"/notes/{note['id']}").json()["blocks"] == [b("a", "Plain"), b("s", "Bellman-Ford", kind="send")]


def test_promoting_a_concept_moves_the_branch_and_files_it(client: TestClient, db_session: Session):
    dijkstra = client.post("/workspace/concepts", json={"name": "Dijkstra"}, headers=OWNER).json()
    folder = client.post("/knowledge", json={"name": "Graph Algorithms"}).json()
    note = today(client)
    write(client, note["id"], [
        b("x", "Morning lecture"),
        b("s", "[[Bellman-Ford]]", 0, "send"),
        b("c1", "Handles **negative** edges", 1),
        b("c2", f"contrasts with:: [[c:{dijkstra['id']}]]", 1),
        b("y", "Lunch"),
    ])
    response = promote(client, note["id"], block_id="s", kind="concept", folder_id=folder["id"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["kind"], body["item_name"], body["folder_id"]) == ("concept", "Bellman-Ford", folder["id"])
    concept_id = body["item_id"]

    # The branch left the journal; a link took its place.
    assert [item["text"] for item in body["note"]["blocks"]] == ["Morning lecture", f"→ [[c:{concept_id}]]", "Lunch"]
    page = client.get(f"/concepts/{concept_id}").json()
    assert [item["text"] for item in page["blocks"]] == ["Handles **negative** edges", f"contrasts with:: [[c:{dijkstra['id']}]]"]
    assert page["description"] == "Handles negative edges"
    assert db_session.query(models.Relationship).filter_by(source_concept_id=concept_id, relationship_type="CONTRASTS_WITH").count() == 1
    files = [entry for entry in client.get("/knowledge").json() if entry["concept_id"] == concept_id]
    assert [(entry["name"], entry["parent_id"]) for entry in files] == [("Bellman-Ford", folder["id"])]

    origin = client.get(f"/origins/concept/{concept_id}").json()
    assert (origin["source_note_id"], origin["journal_date"]) == (note["id"], "2026-11-04")
    # The journal's link bullet shows up as a mention of the new concept.
    assert client.get(f"/concepts/{concept_id}/mentions").json()["notes"][0]["note_id"] == note["id"]


def test_parts_of_a_new_concept_left_blank_add_nothing_to_its_page(client: TestClient):
    note = today(client)
    write(client, note["id"], [b("s", "Kahn", 0, "send"), b("c0", "", 1), b("c1", "Queue of ready vertices", 1), b("c2", "", 1), b("c3", "Then a count", 1), b("c4", "", 1)])
    concept_id = promote(client, note["id"], block_id="s", kind="concept").json()["item_id"]
    assert [item["text"] for item in client.get(f"/concepts/{concept_id}").json()["blocks"]] == ["Queue of ready vertices", "", "Then a count"]


def test_a_cited_new_concept_can_bring_its_page_and_folder(client: TestClient):
    heap = client.post("/workspace/concepts", json={"name": "Heap"}, headers=OWNER).json()
    payload = {"name": "Prim", "folder_name": "Graphs", "blocks": [b("p1", "Grows a tree"), b("p2", f"uses:: [[c:{heap['id']}]]"), b("p3", "type:: algorithm"), b("p4", "Dense graphs"), b("p5", "why", 1)]}
    made = client.post("/workspace/concepts", json=payload, headers=OWNER)
    assert made.status_code == 201, made.text
    assert unquote(made.headers["X-Workspace-Notice"]).startswith("Created “Prim” in Graphs")
    page = client.get(f"/concepts/{made.json()['id']}").json()
    assert (page["description"], page["concept_type"], len(page["blocks"])) == ("Grows a tree", "algorithm", 5)
    assert [(row["relationship_type"], row["target_concept_id"]) for row in client.get("/relationships").json()] == [("USES", heap["id"])]
    entries = client.get("/knowledge").json()
    graphs = next(entry for entry in entries if entry["name"] == "Graphs")
    assert next(entry for entry in entries if entry["concept_id"] == page["id"])["parent_id"] == graphs["id"]
    # Undone in one step: the concept and the folder made for it.
    action = made.headers["X-Workspace-Action"]
    assert client.post(f"/workspace/history/{action}/undo", headers=OWNER).status_code == 200
    assert {entry["name"] for entry in client.get("/knowledge").json()}.isdisjoint({"Graphs", "Prim"})


def test_promoting_a_note_or_addition_and_the_inbox(client: TestClient):
    queue = client.post("/workspace/concepts", json={"name": "Priority queue"}, headers=OWNER).json()
    note = today(client)
    write(client, note["id"], [b("n", "Shortest path ideas", 0, "send"), b("n1", "Greedy works with positive weights", 1), b("a", f"About [[c:{queue['id']}]]", 0, "send"), b("a1", "Binary heap gives log n", 1)])

    as_note = promote(client, note["id"], block_id="n", kind="note").json()
    inbox = [entry for entry in client.get("/knowledge").json() if entry["name"] == "Inbox" and entry["parent_id"] is None]
    assert len(inbox) == 1 and as_note["folder_id"] == inbox[0]["id"]  # no folder chosen: the Inbox, created once
    created = client.get(f"/notes/{as_note['item_id']}").json()
    assert (created["name"], [item["text"] for item in created["blocks"]]) == ("Shortest path ideas", ["Greedy works with positive weights"])
    assert "kind" not in created["blocks"][0]

    added = promote(client, note["id"], block_id="a", kind="concept_addition", concept_id=queue["id"]).json()
    assert [item["text"] for item in client.get(f"/concepts/{queue['id']}").json()["blocks"]] == [f"About [[c:{queue['id']}]]", "Binary heap gives log n"]
    assert [item["text"] for item in added["note"]["blocks"]] == [f"→ [[n:{as_note['item_id']}]]", f"→ added to [[c:{queue['id']}]]"]
    assert promote(client, note["id"], block_id="missing", kind="note").status_code == 400
    assert len([entry for entry in client.get("/knowledge").json() if entry["name"] == "Inbox"]) == 1


def test_promoting_a_flowchart_chains_the_steps(client: TestClient):
    note = today(client)
    write(client, note["id"], [b("f", "Make tea", 0, "send"), b("s1", "Boil water", 1), b("d1", "Use fresh water", 2), b("s2", "Steep **3 minutes**", 1), b("s3", "Pour", 1)])
    body = promote(client, note["id"], block_id="f", kind="flowchart").json()
    detail = client.get(f"/flowcharts/{body['item_id']}").json()
    labels = {node["id"]: node["label"] for node in detail["nodes"]}
    assert [node["label"] for node in detail["nodes"]] == ["Boil water", "Steep 3 minutes", "Pour"]
    assert detail["nodes"][0]["description"] == "Use fresh water"
    assert [(labels[edge["source_node_id"]], labels[edge["target_node_id"]]) for edge in detail["edges"]] == [("Boil water", "Steep 3 minutes"), ("Steep 3 minutes", "Pour")]
    assert detail["flowchart"]["name"] == "Make tea"


def test_a_taken_concept_name_offers_the_existing_concept(client: TestClient):
    existing = client.post("/workspace/concepts", json={"name": "Heap"}, headers=OWNER).json()
    note = today(client)
    write(client, note["id"], [b("s", "Heap", 0, "send")])
    response = promote(client, note["id"], block_id="s", kind="concept")
    assert response.status_code == 409
    assert response.json()["detail"]["concept_id"] == existing["id"]
    assert client.get(f"/notes/{note['id']}").json()["blocks"][0]["text"] == "Heap"  # nothing moved


def test_one_undo_puts_the_branch_back_and_removes_what_was_made(client: TestClient):
    note = today(client)
    write(client, note["id"], [b("s", "Topological sort", 0, "send"), b("c", "Orders a DAG", 1)])
    response = promote(client, note["id"], block_id="s", kind="concept")
    action = response.headers["X-Workspace-Action"]
    assert response.headers["X-Workspace-Label"] == "Promote%20to%20concept"
    changes = json.loads(response.headers["X-Workspace-Changes"])
    assert changes["notes"] and changes["concepts"] and changes["entries"]

    assert client.post(f"/workspace/history/{action}/undo", headers=OWNER).status_code == 200
    assert client.get(f"/notes/{note['id']}").json()["blocks"] == [b("s", "Topological sort", 0, "send"), b("c", "Orders a DAG", 1)]
    assert client.get("/concepts").json() == []
    assert not any(entry["entry_type"] == "concept" for entry in client.get("/knowledge").json())
    assert client.post(f"/workspace/history/{action}/redo", headers=OWNER).status_code == 200
    assert [item["name"] for item in client.get("/concepts").json()] == ["Topological sort"]


def test_folder_suggestion_follows_the_cited_concepts(client: TestClient):
    folder = client.post("/knowledge", json={"name": "Graph Algorithms"}).json()
    dijkstra = client.post("/workspace/concepts", json={"name": "Dijkstra"}, headers=OWNER).json()
    client.post(f"/workspace/concepts/{dijkstra['id']}/move", json={"folder_id": folder["id"]}, headers=OWNER)
    note = today(client)
    write(client, note["id"], [b("s", "Faster than [[c:%d]]?" % dijkstra["id"], 0, "send"), b("t", "Unrelated", 0, "send")])
    assert client.get(f"/notes/{note['id']}/blocks/s/suggestion").json() == {"folder_id": folder["id"], "folder_name": "Graph Algorithms", "inbox": False, "concept_place": "Graph Algorithms"}
    unrelated = client.get(f"/notes/{note['id']}/blocks/t/suggestion").json()
    # Dijkstra was filed in the Inbox when it was created, before it was moved; so the Inbox exists now.
    assert (unrelated["folder_name"], unrelated["inbox"], unrelated["concept_place"]) == ("Inbox", True, "Inbox")


def test_migration_adds_journal_dates_after_a_backup(tmp_path):
    database = tmp_path / "semantic_study.db"
    engine = create_engine(f"sqlite:///{database}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE vaults (id INTEGER PRIMARY KEY, name TEXT, sort_order INTEGER, created_at DATETIME)"))
        connection.execute(text("CREATE TABLE knowledge_entries (id INTEGER PRIMARY KEY)"))
        connection.execute(text("CREATE TABLE notes (id INTEGER PRIMARY KEY, name TEXT, vault_id INTEGER NOT NULL DEFAULT 1)"))
        connection.execute(text("INSERT INTO notes (id, name) VALUES (1, 'Old note')"))
    assert ensure_journal(engine) is not None
    assert len(list(tmp_path.glob("semantic_study.before-journal-*.sqlite3"))) == 1
    with engine.connect() as connection:
        assert connection.execute(text("SELECT name, journal_date FROM notes")).one() == ("Old note", None)
    assert "promotions" in inspect(engine).get_table_names()
    assert any(index["name"] == "ix_notes_vault_journal_date" and index["unique"] for index in inspect(engine).get_indexes("notes"))
    assert ensure_journal(engine) is None


def test_the_note_list_counts_waiting_send_bullets(client: TestClient):
    note = today(client)
    write(client, note["id"], [b("a", "One", 0, "send"), b("b", "Two"), b("c", "Three", 1, "send")])
    listed = next(item for item in client.get("/notes").json() if item["id"] == note["id"])
    assert listed["send_count"] == 2


def test_daily_notes_with_their_first_automatic_name_take_the_numeric_one(tmp_path):
    database = tmp_path / "semantic_study.db"
    engine = create_engine(f"sqlite:///{database}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE notes (id INTEGER PRIMARY KEY, name TEXT, journal_date DATE)"))
        connection.execute(text(
            "INSERT INTO notes (id, name, journal_date) VALUES "
            "(1, 'Wed 4 Nov 2026', '2026-11-04'), (2, 'Exam prep', '2026-11-03'), (3, 'Thu 1 Jan 2026', '2026-01-01'), (4, 'Wed 4 Nov 2026', NULL)"
        ))
    assert rename_daily_notes(engine) is not None
    assert len(list(tmp_path.glob("semantic_study.before-daily-note-names-*.sqlite3"))) == 1
    with engine.connect() as connection:
        names = dict(connection.execute(text("SELECT id, name FROM notes")).all())
    # Renamed by hand, or not a daily note at all: left alone.
    assert names == {1: "11/4/2026", 2: "Exam prep", 3: "1/1/2026", 4: "Wed 4 Nov 2026"}
    assert rename_daily_notes(engine) is None


def test_filed_notes_move_to_the_journal_once_after_a_backup(tmp_path):
    from app.migrations import move_filed_notes_to_journal  # kept for old databases, no longer run at startup

    database = tmp_path / "semantic_study.db"
    engine = create_engine(f"sqlite:///{database}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE notes (id INTEGER PRIMARY KEY, name TEXT, folder_id INTEGER)"))
        connection.execute(text("INSERT INTO notes (id, name, folder_id) VALUES (1, 'Lecture', 4), (2, 'Daily', NULL)"))
    assert move_filed_notes_to_journal(engine) is not None
    assert len(list(tmp_path.glob("semantic_study.before-notes-to-journal-*.sqlite3"))) == 1
    with engine.connect() as connection:
        assert connection.execute(text("SELECT id, name, folder_id FROM notes ORDER BY id")).all() == [(1, "Lecture", None), (2, "Daily", None)]
    assert move_filed_notes_to_journal(engine) is None


def test_a_new_daily_note_takes_the_name_the_browser_gives_it(client: TestClient):
    response = client.post("/journal/today", json={"date": "2026-11-05", "name": "11/5/2026 7:42 AM"}, headers=OWNER)
    assert response.json()["name"] == "11/5/2026 7:42 AM"
    again = client.post("/journal/today", json={"date": "2026-11-05", "name": "11/5/2026 9:00 PM"}, headers=OWNER).json()
    assert again["name"] == "11/5/2026 7:42 AM"  # it's the same note: its name doesn't change


def test_the_journal_loads_a_page_at_a_time_and_concepts_without_pages(client: TestClient):
    for number in range(1, 6):
        today(client, f"2026-11-0{number}")
    first = client.get("/notes", params={"offset": 0, "limit": 2}).json()
    rest = client.get("/notes", params={"offset": 2, "limit": 10}).json()
    assert [item["journal_date"] for item in first] == ["2026-11-05", "2026-11-04"]  # newest first
    assert [item["journal_date"] for item in rest] == ["2026-11-03", "2026-11-02", "2026-11-01"]
    assert len(client.get("/notes").json()) == 5  # without paging: all of them

    concept = client.post("/workspace/concepts", json={"name": "Heap", "description": "A tree"}, headers=OWNER).json()
    assert client.get("/concepts").json()[0]["blocks"]  # with its page
    light = client.get("/concepts", params={"pages": "false"}).json()[0]
    assert (light["id"], light["description"], light["blocks"]) == (concept["id"], "A tree", None)
    assert client.get(f"/concepts/{concept['id']}").json()["blocks"]  # the page, when it's opened


def test_automatic_note_times_become_24_hour_once_after_a_backup(tmp_path):
    database = tmp_path / "semantic_study.db"
    engine = create_engine(f"sqlite:///{database}")
    models.Base.metadata.create_all(engine)
    names = {1: "11/4/2026 7:36\u202fPM", 2: "1/1/2026 9:12 AM", 3: "Lecture 14", 4: "11/4/2026 12:05 A", 5: "11/4/2026", 6: "11/4/2026 12:00 P", 7: "11/4/2026 19:36"}
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO vaults (id, name, created_at) VALUES (1, 'My notebook', '2026-01-01')"))
        for note_id, name in names.items():
            connection.execute(text(
                "INSERT INTO notes (id, vault_id, name, sort_order, blocks, created_at, updated_at) VALUES (:id, 1, :name, 0, '[]', '2026-01-01', '2026-01-01')"
            ), {"id": note_id, "name": name})

    assert military_note_times(engine) is not None  # the backup
    with engine.connect() as connection:
        renamed = dict(connection.execute(text("SELECT id, name FROM notes")).all())
    assert renamed == {1: "11/4/2026 19:36", 2: "1/1/2026 09:12", 3: "Lecture 14", 4: "11/4/2026 00:05", 5: "11/4/2026", 6: "11/4/2026 12:00", 7: "11/4/2026 19:36"}
    assert military_note_times(engine) is None  # nothing left to rename: no second backup


def test_an_undone_concept_does_not_hold_on_to_its_name(client: TestClient):
    """Create, undo, Create again works, as do undoing and redoing that; the one in Trash waits until the name is free."""
    note = today(client)
    names = lambda: [item["name"] for item in client.get("/concepts").json()]
    history = lambda action, way: client.post(f"/workspace/history/{action}/{way}", headers=OWNER)
    write(client, note["id"], [b("s", "Heap", 0, "send")])
    first = promote(client, note["id"], block_id="s", kind="concept")
    assert first.status_code == 200
    assert history(first.headers["X-Workspace-Action"], "undo").status_code == 200
    batch = next(item["id"] for item in client.get("/workspace/trash").json() if item["kind"] == "concept")

    second = promote(client, note["id"], block_id="s", kind="concept")
    assert (second.status_code, names()) == (200, ["Heap"])
    for way, left in [("undo", []), ("redo", ["Heap"])]:
        assert history(second.headers["X-Workspace-Action"], way).status_code == 200
        assert names() == left

    refused = client.post(f"/workspace/trash/{batch}/restore", headers=OWNER)
    assert (refused.status_code, refused.json()["detail"]) == (409, "Another concept is called “Heap” now. Rename it first, then bring this one back.")
    current = client.get("/concepts").json()[0]["id"]
    assert client.patch(f"/workspace/concepts/{current}", json={"name": "Binary heap"}, headers=OWNER).status_code == 200
    assert client.post(f"/workspace/trash/{batch}/restore", headers=OWNER).status_code == 200
    assert sorted(names()) == ["Binary heap", "Heap"]
