from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import models, schemas
from app.crud import create_concept


def make_folder(client: TestClient, name: str, parent_id: int | None = None) -> dict:
    response = client.post("/knowledge", json={"name": name, "parent_id": parent_id})
    assert response.status_code == 201, response.text
    return response.json()


def make_flowchart(client: TestClient, name: str, folder_id: int | None = None) -> dict:
    response = client.post("/flowcharts", json={"name": name, "folder_id": folder_id})
    assert response.status_code == 201, response.text
    return response.json()


def make_concept_entry(db_session: Session, name: str, parent_id: int | None, sort_order: int) -> models.KnowledgeEntry:
    concept = create_concept(db_session, schemas.ConceptCreate(name=name))
    entry = models.KnowledgeEntry(
        parent_id=parent_id, name=name, entry_type="concept", concept_id=concept.id, sort_order=sort_order
    )
    db_session.add(entry)
    db_session.commit()
    return entry


def move_flowchart(client: TestClient, flowchart_id: int, folder_id: int | None, position: int | None = None):
    return client.post(f"/flowcharts/{flowchart_id}/move", json={"folder_id": folder_id, "position": position})


def move_folder(client: TestClient, entry_id: int, parent_id: int | None, position: int | None = None):
    return client.post(f"/knowledge/{entry_id}/move", json={"parent_id": parent_id, "position": position})


def folder_names(client: TestClient, parent_id: int | None) -> list[str]:
    """Folder names under parent_id in the order GET /knowledge returns them (sort_order, id)."""
    return [
        entry["name"]
        for entry in client.get("/knowledge").json()
        if entry["entry_type"] == "folder" and entry["parent_id"] == parent_id
    ]


def flowchart_names(client: TestClient, folder_id: int | None) -> list[str]:
    charts = [chart for chart in client.get("/flowcharts").json() if chart["folder_id"] == folder_id]
    return [chart["name"] for chart in sorted(charts, key=lambda chart: (chart["sort_order"], chart["id"]))]


def snapshot(client: TestClient) -> tuple[list[dict], list[tuple]]:
    """Everything a move may change: every entry, and each flowchart's placement."""
    entries = client.get("/knowledge").json()
    charts = [(chart["id"], chart["folder_id"], chart["sort_order"]) for chart in client.get("/flowcharts").json()]
    return entries, charts


# --- moving flowcharts ------------------------------------------------------------------------------------------------


def test_move_a_flowchart_into_a_folder_between_folders_and_to_the_root(client: TestClient):
    a = make_folder(client, "A")
    b = make_folder(client, "B")
    chart = make_flowchart(client, "Chart")

    response = move_flowchart(client, chart["id"], a["id"])
    assert response.status_code == 200, response.text
    assert [(item["id"], item["folder_id"]) for item in response.json()] == [(chart["id"], a["id"])]
    assert flowchart_names(client, a["id"]) == ["Chart"]
    assert flowchart_names(client, None) == []

    assert move_flowchart(client, chart["id"], b["id"]).status_code == 200
    assert flowchart_names(client, a["id"]) == []
    assert flowchart_names(client, b["id"]) == ["Chart"]

    assert move_flowchart(client, chart["id"], None).status_code == 200
    assert flowchart_names(client, b["id"]) == []
    assert flowchart_names(client, None) == ["Chart"]
    assert client.get(f"/flowcharts/{chart['id']}").json()["flowchart"]["folder_id"] is None


def test_reorder_sibling_flowcharts_keeps_unique_contiguous_positions(client: TestClient):
    folder = make_folder(client, "Folder")
    one, two, three = (make_flowchart(client, name, folder["id"]) for name in ("One", "Two", "Three"))
    assert flowchart_names(client, folder["id"]) == ["One", "Two", "Three"]  # new flowcharts are appended

    body = move_flowchart(client, three["id"], folder["id"], 0).json()
    assert [item["name"] for item in body] == ["Three", "One", "Two"]
    assert [item["sort_order"] for item in body] == [0, 1, 2]

    assert move_flowchart(client, three["id"], folder["id"], 1).status_code == 200
    assert flowchart_names(client, folder["id"]) == ["One", "Three", "Two"]

    # No position, or one past the end, appends.
    assert move_flowchart(client, one["id"], folder["id"]).status_code == 200
    assert flowchart_names(client, folder["id"]) == ["Three", "Two", "One"]
    assert move_flowchart(client, three["id"], folder["id"], 99).status_code == 200
    assert flowchart_names(client, folder["id"]) == ["Two", "One", "Three"]

    orders = sorted(chart["sort_order"] for chart in client.get("/flowcharts").json())
    assert orders == [0, 1, 2]
    assert {chart["id"] for chart in client.get("/flowcharts").json()} == {one["id"], two["id"], three["id"]}


def test_move_a_flowchart_into_a_chosen_position_of_another_folder(client: TestClient):
    source = make_folder(client, "Source")
    target = make_folder(client, "Target")
    make_flowchart(client, "T1", target["id"])
    make_flowchart(client, "T2", target["id"])
    moved = make_flowchart(client, "Moved", source["id"])
    make_flowchart(client, "Stays", source["id"])

    assert move_flowchart(client, moved["id"], target["id"], 1).status_code == 200
    assert flowchart_names(client, target["id"]) == ["T1", "Moved", "T2"]
    assert flowchart_names(client, source["id"]) == ["Stays"]


def test_moving_a_flowchart_rejects_invalid_targets_and_missing_ids(client: TestClient, db_session: Session):
    folder = make_folder(client, "Folder")
    concept_entry = make_concept_entry(db_session, "A Concept", folder["id"], 0)
    chart = make_flowchart(client, "Chart", folder["id"])
    before = snapshot(client)

    missing_folder = move_flowchart(client, chart["id"], 9999)
    assert missing_folder.status_code == 400
    assert "does not exist" in missing_folder.json()["detail"]

    not_a_folder = move_flowchart(client, chart["id"], concept_entry.id)
    assert not_a_folder.status_code == 400
    assert "folder" in not_a_folder.json()["detail"]

    missing_chart = move_flowchart(client, 9999, folder["id"])
    assert missing_chart.status_code == 404
    assert missing_chart.json()["detail"] == "Flowchart not found"

    assert move_flowchart(client, chart["id"], folder["id"], -1).status_code == 422
    assert snapshot(client) == before


def test_moving_a_flowchart_keeps_its_contents_and_detail_links(client: TestClient):
    home = make_folder(client, "Home")
    elsewhere = make_folder(client, "Elsewhere")
    parent = make_flowchart(client, "Parent", home["id"])
    child = make_flowchart(client, "Child", home["id"])
    step = client.post(
        f"/flowcharts/{parent['id']}/nodes", json={"label": "Step", "child_flowchart_id": child["id"]}
    ).json()
    other = client.post(f"/flowcharts/{parent['id']}/nodes", json={"label": "Other"}).json()
    edge = client.post(
        f"/flowcharts/{parent['id']}/edges", json={"source_node_id": step["id"], "target_node_id": other["id"]}
    ).json()

    assert move_flowchart(client, child["id"], elsewhere["id"]).status_code == 200
    assert move_flowchart(client, parent["id"], None).status_code == 200

    detail = client.get(f"/flowcharts/{parent['id']}").json()
    assert detail["flowchart"]["folder_id"] is None
    assert [node["id"] for node in detail["nodes"]] == [step["id"], other["id"]]
    assert detail["nodes"][0]["child_flowchart_id"] == child["id"]
    assert [item["id"] for item in detail["edges"]] == [edge["id"]]
    moved_child = next(chart for chart in client.get("/flowcharts").json() if chart["id"] == child["id"])
    assert moved_child["folder_id"] == elsewhere["id"]
    assert moved_child["used_by_count"] == 1


# --- moving folders ---------------------------------------------------------------------------------------------------


def test_move_a_folder_under_another_folder_and_back_to_the_root(client: TestClient):
    a = make_folder(client, "A")
    b = make_folder(client, "B")
    inner = make_folder(client, "Inner", b["id"])
    chart = make_flowchart(client, "Chart", b["id"])

    response = move_folder(client, b["id"], a["id"])
    assert response.status_code == 200, response.text
    assert folder_names(client, None) == ["A"]
    assert folder_names(client, a["id"]) == ["B"]
    # What lives inside the moved folder travels with it, untouched.
    assert folder_names(client, b["id"]) == ["Inner"]
    assert flowchart_names(client, b["id"]) == ["Chart"]
    assert inner["id"] in {entry["id"] for entry in client.get("/knowledge").json()}
    assert chart["id"] in {item["id"] for item in client.get("/flowcharts").json()}

    assert move_folder(client, b["id"], None).status_code == 200
    assert folder_names(client, None) == ["A", "B"]
    assert folder_names(client, a["id"]) == []


def test_reorder_sibling_folders_gives_unique_stable_positions(client: TestClient):
    names = ["One", "Two", "Three", "Four"]
    folders = {name: make_folder(client, name) for name in names}
    assert folder_names(client, None) == names  # new folders are appended

    body = move_folder(client, folders["Four"]["id"], None, 0).json()
    assert [entry["name"] for entry in body] == ["Four", "One", "Two", "Three"]
    assert [entry["sort_order"] for entry in body] == [0, 1, 2, 3]

    assert move_folder(client, folders["One"]["id"], None, 2).status_code == 200
    assert folder_names(client, None) == ["Four", "Two", "One", "Three"]

    assert move_folder(client, folders["Four"]["id"], None).status_code == 200  # no position appends
    assert folder_names(client, None) == ["Two", "One", "Three", "Four"]

    orders = [entry["sort_order"] for entry in client.get("/knowledge").json()]
    assert sorted(orders) == [0, 1, 2, 3]


def test_reordering_untangles_folders_that_shared_a_position(client: TestClient, db_session: Session):
    # Older databases hold sibling folders that all have sort_order 0 (ordered by id only).
    for name in ("One", "Two", "Three"):
        db_session.add(models.KnowledgeEntry(parent_id=None, name=name, entry_type="folder", sort_order=0))
    db_session.commit()
    three = next(entry for entry in client.get("/knowledge").json() if entry["name"] == "Three")

    assert move_folder(client, three["id"], None, 1).status_code == 200

    assert folder_names(client, None) == ["One", "Three", "Two"]
    assert sorted(entry["sort_order"] for entry in client.get("/knowledge").json()) == [0, 1, 2]


def test_reordering_folders_keeps_concept_files_in_the_same_parent(client: TestClient, db_session: Session):
    parent = make_folder(client, "Parent")
    first = make_folder(client, "First", parent["id"])
    concept_entry = make_concept_entry(db_session, "A Concept", parent["id"], 1)
    second = make_folder(client, "Second", parent["id"])

    assert move_folder(client, second["id"], parent["id"], 0).status_code == 200

    children = [entry for entry in client.get("/knowledge").json() if entry["parent_id"] == parent["id"]]
    assert [entry["name"] for entry in children] == ["Second", "First", "A Concept"]
    assert [entry["sort_order"] for entry in children] == [0, 1, 2]
    kept = next(entry for entry in children if entry["id"] == concept_entry.id)
    assert kept["entry_type"] == "concept" and kept["concept_id"] == concept_entry.concept_id
    assert first["id"] in {entry["id"] for entry in children}


def test_a_folder_cannot_be_moved_into_itself_or_a_descendant(client: TestClient):
    a = make_folder(client, "A")
    b = make_folder(client, "B", a["id"])
    c = make_folder(client, "C", b["id"])
    before = snapshot(client)

    into_itself = move_folder(client, a["id"], a["id"])
    assert into_itself.status_code == 400
    assert into_itself.json()["detail"] == "A folder cannot be moved into itself"

    into_child = move_folder(client, a["id"], b["id"])
    assert into_child.status_code == 400
    assert into_child.json()["detail"] == "A folder cannot be moved into one of its own subfolders"

    into_grandchild = move_folder(client, a["id"], c["id"])
    assert into_grandchild.status_code == 400

    assert snapshot(client) == before


def test_moving_a_folder_rejects_invalid_targets_entry_types_and_missing_ids(client: TestClient, db_session: Session):
    folder = make_folder(client, "Folder")
    other = make_folder(client, "Other")
    concept_entry = make_concept_entry(db_session, "A Concept", folder["id"], 0)
    chart = make_flowchart(client, "Chart", folder["id"])
    before = snapshot(client)

    onto_concept = move_folder(client, other["id"], concept_entry.id)
    assert onto_concept.status_code == 400
    assert onto_concept.json()["detail"] == "parent_id must refer to a folder"

    missing_target = move_folder(client, other["id"], 9999)
    assert missing_target.status_code == 400
    assert missing_target.json()["detail"] == "parent_id does not exist"

    missing_folder = move_folder(client, 9999, folder["id"])
    assert missing_folder.status_code == 404
    assert missing_folder.json()["detail"] == "Folder not found"

    concept_as_source = move_folder(client, concept_entry.id, other["id"])
    assert concept_as_source.status_code == 400
    assert concept_as_source.json()["detail"] == "Only folders can be moved"

    assert move_folder(client, other["id"], folder["id"], -1).status_code == 422
    assert chart["folder_id"] == folder["id"]

    assert snapshot(client) == before


def test_a_rejected_reorder_changes_no_row(client: TestClient, db_session: Session):
    a = make_folder(client, "A")
    b = make_folder(client, "B", a["id"])
    make_folder(client, "C", a["id"])
    before = [
        (entry.id, entry.parent_id, entry.sort_order)
        for entry in db_session.query(models.KnowledgeEntry).order_by(models.KnowledgeEntry.id).all()
    ]

    # Would reorder A's children *and* create a cycle; nothing at all may be written.
    assert move_folder(client, a["id"], b["id"], 0).status_code == 400

    db_session.expire_all()
    after = [
        (entry.id, entry.parent_id, entry.sort_order)
        for entry in db_session.query(models.KnowledgeEntry).order_by(models.KnowledgeEntry.id).all()
    ]
    assert after == before


def test_moves_preserve_every_existing_record(client: TestClient, db_session: Session):
    a = make_folder(client, "A")
    b = make_folder(client, "B")
    concept_entry = make_concept_entry(db_session, "A Concept", a["id"], 0)
    chart = make_flowchart(client, "Chart", a["id"])
    node = client.post(f"/flowcharts/{chart['id']}/nodes", json={"label": "Step", "concept_id": concept_entry.concept_id}).json()

    def counts() -> tuple[int, ...]:
        return tuple(
            db_session.query(model).count()
            for model in (models.Concept, models.KnowledgeEntry, models.Flowchart, models.FlowNode, models.FlowEdge)
        )

    before = counts()
    assert move_flowchart(client, chart["id"], b["id"]).status_code == 200
    assert move_folder(client, a["id"], b["id"]).status_code == 200
    assert move_folder(client, a["id"], None, 0).status_code == 200
    assert move_flowchart(client, chart["id"], None).status_code == 200

    assert counts() == before
    assert client.get(f"/flowcharts/{chart['id']}").json()["nodes"][0]["id"] == node["id"]
    kept = next(entry for entry in client.get("/knowledge").json() if entry["id"] == concept_entry.id)
    assert kept["parent_id"] == a["id"]


def test_patching_a_flowchart_into_another_folder_appends_it(client: TestClient):
    a = make_folder(client, "A")
    b = make_folder(client, "B")
    make_flowchart(client, "B1", b["id"])
    make_flowchart(client, "B2", b["id"])
    chart = make_flowchart(client, "Chart", a["id"])

    assert client.patch(f"/flowcharts/{chart['id']}", json={"folder_id": b["id"]}).status_code == 200
    assert flowchart_names(client, b["id"]) == ["B1", "B2", "Chart"]
