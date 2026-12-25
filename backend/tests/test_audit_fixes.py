"""What the December 2026 audit found: history on the wrong step, flowcharts left behind, days off by one, lost edits."""

from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import models
from app.flowchart_text import match_steps


OWNER = {"X-Workspace-Session": "audit-test"}


def line(block_id: str, text: str, depth: int = 0) -> dict:
    return {"id": block_id, "text": text, "depth": depth, "collapsed": False, "style": "text"}


def make_note(client: TestClient, blocks: list[dict], name: str = "Process") -> dict:
    note = client.post("/notes", json={"name": name}, headers=OWNER).json()
    return save(client, note["id"], blocks)


def save(client: TestClient, note_id: int, blocks: list[dict], **extra) -> dict:
    response = client.patch(f"/notes/{note_id}", json={"blocks": blocks, **extra}, headers=OWNER)
    assert response.status_code == 200, response.text
    return response.json()


def chart_of(client: TestClient, note_id: int) -> dict:
    [chart] = [item for item in client.get("/flowcharts").json() if item["note_id"] == note_id and item["used_by_count"] == 0]
    return client.get(f"/flowcharts/{chart['id']}").json()


def steps(client: TestClient, note_id: int) -> dict[str, int]:
    return {node["label"]: node["id"] for node in chart_of(client, note_id)["nodes"]}


def test_a_step_keeps_its_recall_history_when_the_text_around_it_changes(client: TestClient, db_session: Session):
    head = line("f", "flowchart:: Tea")
    note = make_note(client, [head, line("a", "Boil water -> Steep -> Pour", 1), line("b", "Drink", 1)])
    before = steps(client, note["id"])
    client.post("/recall/results", json={"node_id": before["Steep"], "knew": False}, headers=OWNER)

    # A step put in front of it on its line, then its line split, then the line moved: still the same step.
    for blocks in (
        [head, line("a", "Boil water -> Warm the pot -> Steep -> Pour", 1), line("b", "Drink", 1)],
        [head, line("a", "Boil water -> Warm the pot", 1), line("c", "Steep -> Pour", 1), line("b", "Drink", 1)],
        [head, line("c", "Steep", 1), line("a", "Boil water -> Pour", 1), line("b", "Drink", 1)],
        [head, line("c", "Steep three minutes", 1), line("a", "Boil water -> Pour", 1), line("b", "Drink", 1)],  # reworded
    ):
        save(client, note["id"], blocks)
        after = steps(client, note["id"])
        steep = next(label for label in after if label.startswith("Steep"))
        assert after[steep] == before["Steep"]
        assert after["Pour"] == before["Pour"] and after["Drink"] == before["Drink"]
    missed = {row.node_id: row.missed_count for row in db_session.query(models.FlowNodeMemory)}
    assert missed == {before["Steep"]: 1}


def test_a_new_step_never_starts_with_a_deleted_steps_history(client: TestClient, db_session: Session):
    head = line("f", "flowchart:: Tea")
    note = make_note(client, [head, line("a", "Boil", 1), line("b", "Steep", 1)])
    gone = steps(client, note["id"])["Steep"]
    client.post("/recall/results", json={"node_id": gone, "knew": False}, headers=OWNER)
    save(client, note["id"], [head, line("a", "Boil", 1)])
    save(client, note["id"], [head, line("a", "Boil", 1), line("z", "Something else", 1)])
    assert steps(client, note["id"])["Something else"] != gone


def test_a_detailed_flowchart_stays_with_its_step(client: TestClient):
    head, detail = line("f", "flowchart:: Tea"), line("d", "Heat to 95 degrees", 2)
    note = make_note(client, [head, line("a", "Fill -> Boil", 1), detail, line("b", "Pour", 1)])
    child = next(node["child_flowchart_id"] for node in chart_of(client, note["id"])["nodes"] if node["label"] == "Boil")
    assert child is not None
    save(client, note["id"], [head, line("a", "Fill -> Close the lid -> Boil", 1), detail, line("b", "Pour", 1)])
    after = {node["label"]: node["child_flowchart_id"] for node in chart_of(client, note["id"])["nodes"]}
    assert after == {"Fill": None, "Close the lid": None, "Boil": child, "Pour": None}


def test_matching_prefers_names_then_likeness():
    old = [("a", "Read"), ("a#1", "Check the total"), ("a#2", "Done")]
    assert match_steps(old, [("a", "Read"), ("a#1", "Print"), ("a#2", "Check the totals"), ("a#3", "Done")]) == {0: 0, 3: 2, 2: 1}
    assert match_steps(old, [("a", "Read"), ("a#1", "Something new"), ("a#2", "Done")]) == {0: 0, 2: 2, 1: 1}  # reworded in place
    assert match_steps([("a", "X"), ("b", "X")], [("b", "X"), ("a", "X")]) == {0: 1, 1: 0}  # two of the same name: by place


def test_a_flowchart_goes_to_trash_and_back_with_what_it_is_written_in(client: TestClient):
    blocks = [line("f", "flowchart:: Tea"), line("a", "Boil -> Pour", 1), line("d", "Heat", 2)]
    note = make_note(client, blocks)
    page = client.post("/workspace/concepts", json={"name": "Tea making"}, headers=OWNER).json()
    client.patch(f"/workspace/concepts/{page['id']}", json={"blocks": [line("g", "flowchart:: Coffee"), line("h", "Grind", 1)]}, headers=OWNER)
    listed = {item["id"]: client.get(f"/flowcharts/{item['id']}").json() for item in client.get("/flowcharts").json()}
    assert len(listed) == 3  # Tea, its detailed flowchart, Coffee

    client.delete(f"/notes/{note['id']}", headers=OWNER)
    client.delete(f"/workspace/concepts/{page['id']}", headers=OWNER)
    assert client.get("/flowcharts").json() == []
    assert client.get("/workspace/search", params={"q": "Tea"}).json() == []
    for batch in client.get("/workspace/trash").json():
        assert client.post(f"/workspace/trash/{batch['id']}/restore", headers=OWNER).status_code == 200
    back = {item["id"]: client.get(f"/flowcharts/{item['id']}").json() for item in client.get("/flowcharts").json()}
    assert {key: (value["nodes"], value["edges"]) for key, value in back.items()} == {key: (value["nodes"], value["edges"]) for key, value in listed.items()}
    save(client, note["id"], [*blocks, line("z", "More")])
    assert len(client.get("/flowcharts").json()) == 3  # the same ones, not new copies


def test_a_flowchart_written_as_text_is_removed_through_its_text(client: TestClient, db_session: Session):
    note = make_note(client, [line("f", "flowchart:: Tea"), line("a", "Boil", 1)])
    chart = chart_of(client, note["id"])
    refused = client.delete(f"/flowcharts/{chart['flowchart']['id']}", headers=OWNER)
    assert (refused.status_code, refused.json()["detail"]) == (409, "“Tea” is written as text. Delete its lines there to remove it.")

    # One trashed on its own before this comes back as itself when its note is saved, instead of being made again.
    from app.workspace_service import trash

    trash(db_session, "flowchart", chart["flowchart"]["id"])
    save(client, note["id"], [line("f", "flowchart:: Tea"), line("a", "Boil", 1), line("z", "More")])
    assert chart_of(client, note["id"])["nodes"] == chart["nodes"]


def test_trashing_a_folder_leaves_the_flowcharts_of_its_concepts(client: TestClient):
    folder = client.post("/knowledge", json={"name": "Drinks"}, headers=OWNER).json()
    page = client.post("/workspace/concepts", json={"name": "Tea making"}, headers=OWNER).json()
    client.post(f"/workspace/concepts/{page['id']}/move", json={"folder_id": folder["id"]}, headers=OWNER)
    client.patch(f"/workspace/concepts/{page['id']}", json={"blocks": [line("g", "flowchart:: Tea"), line("h", "Boil", 1)]}, headers=OWNER)
    response = client.delete(f"/knowledge/{folder['id']}", headers=OWNER)
    assert response.status_code == 204, response.text
    assert [item["name"] for item in client.get("/flowcharts").json()] == ["Tea"]


def test_times_say_they_are_utc_and_the_journal_uses_local_days(client: TestClient, db_session: Session):
    from app.promote_service import journal

    note = client.post("/notes", json={"name": "Evening"}, headers=OWNER).json()
    assert datetime.fromisoformat(note["created_at"]).utcoffset().total_seconds() == 0
    # Just before and just after midnight here, whatever this computer's zone: two days, in order.
    late, early = (datetime(2026, 12, 24, 23, 59).astimezone(timezone.utc), datetime(2026, 12, 25, 0, 1).astimezone(timezone.utc))
    db_session.query(models.Note).filter_by(id=note["id"]).update({"created_at": late})
    db_session.add(models.Note(name="Next day", blocks=[], created_at=early))
    db_session.add(models.Note(name="Daily", blocks=[], journal_date=late.astimezone().date(), created_at=datetime(2026, 12, 24, 8).astimezone(timezone.utc)))
    db_session.commit()
    assert [item.name for item in journal(db_session)] == ["Next day", "Evening", "Daily"]


def test_a_save_made_from_an_older_version_is_refused(client: TestClient):
    note = make_note(client, [line("a", "One")])
    mine, theirs = [line("a", "Mine")], [line("a", "Theirs")]
    saved = save(client, note["id"], theirs, base=note["version"])
    assert saved["version"] != note["version"]
    refused = client.patch(f"/notes/{note['id']}", json={"blocks": mine, "base": note["version"]}, headers=OWNER)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "changed_elsewhere")
    assert client.get(f"/notes/{note['id']}").json()["blocks"] == theirs
    save(client, note["id"], theirs, base=note["version"])  # the same outline again: nothing to lose
    client.patch(f"/notes/{note['id']}", json={"name": "Renamed"}, headers=OWNER)
    save(client, note["id"], mine, base=saved["version"])  # a rename isn't a change to the outline
    save(client, note["id"], theirs)  # "Keep this one": no base

    page = client.post("/workspace/concepts", json={"name": "Tea"}, headers=OWNER).json()
    assert page["version"] == client.get(f"/concepts/{page['id']}").json()["version"]
    url = f"/workspace/concepts/{page['id']}"
    assert client.patch(url, json={"blocks": theirs, "base": page["version"]}, headers=OWNER).status_code == 200
    assert client.patch(url, json={"blocks": mine, "base": page["version"]}, headers=OWNER).status_code == 409
