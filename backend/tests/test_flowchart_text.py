"""Flowcharts are written on a concept page with /flowchart (stored "flowchart:: Name"), and built from that text."""

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import models
from app.flowchart_text import flowcharts_into_concepts
from tests.test_placement import OWNER, concept


def line(block_id: str, text: str, depth: int = 0) -> dict:
    return {"id": block_id, "text": text, "depth": depth, "collapsed": False, "style": "text"}


def save(client: TestClient, concept_id: int, blocks: list[dict]):
    response = client.patch(f"/workspace/concepts/{concept_id}", json={"blocks": blocks}, headers=OWNER)
    assert response.status_code == 200, response.text
    return response


def charts_of(client: TestClient, concept_id: int) -> list[dict]:
    return [chart for chart in client.get("/flowcharts").json() if chart["concept_id"] == concept_id]


def detail(client: TestClient, chart_id: int) -> dict:
    return client.get(f"/flowcharts/{chart_id}").json()


def shape(body: dict) -> tuple[list, list]:
    labels = {node["id"]: node["label"] for node in body["nodes"]}
    nodes = sorted((node["label"], node["node_type"]) for node in body["nodes"])
    edges = sorted((labels[edge["source_node_id"]], labels[edge["target_node_id"]], edge["edge_type"], edge["label"]) for edge in body["edges"])
    return nodes, edges


def test_writing_a_flowchart_builds_it_with_steps_decisions_loops_and_new_end_steps(client: TestClient):
    queue = concept(client, "Priority Queue")
    page = concept(client, "Dijkstra")
    save(client, page["id"], [
        line("s", "Shortest paths from one source"),
        line("f", "flowchart:: How it runs"),
        line("a", "Set every distance to infinity, the source to 0", 1),
        line("b", f"Pop the closest vertex from the [[c:{queue['id']}]]", 1),
        line("c", "Relax each edge out of it — dist[v] = min(dist[v], dist[u] + w)", 1),
        line("d", "Any vertex left?", 1),
        line("y", "yes: Pop the closest vertex", 2),
        line("n", "no: Done", 2),
    ])
    concept_after = client.get(f"/concepts/{page['id']}").json()
    assert concept_after["description"] == "Shortest paths from one source"  # the flowchart line isn't the summary
    [chart] = charts_of(client, page["id"])
    assert (chart["name"], chart["source_block_id"]) == ("How it runs", "f")
    nodes, edges = shape(detail(client, chart["id"]))
    assert nodes == sorted([
        ("Set every distance to infinity, the source to 0", "start"), ("Pop the closest vertex from the Priority Queue", "process"),
        ("Relax each edge out of it", "process"), ("Any vertex left?", "decision"), ("Done", "end"),
    ])
    assert ("Any vertex left?", "Pop the closest vertex from the Priority Queue", "yes", "yes") in edges  # a loop back
    assert ("Any vertex left?", "Done", "no", "no") in edges  # a new step at the end
    body = detail(client, chart["id"])
    relax = next(node for node in body["nodes"] if node["label"] == "Relax each edge out of it")
    assert relax["description"] == "dist[v] = min(dist[v], dist[u] + w)"
    pop = next(node for node in body["nodes"] if node["label"].startswith("Pop"))
    assert pop["concept_id"] == queue["id"]
    assert not client.get("/relationships").json()  # "flowchart::" is not a relationship


def test_editing_the_text_keeps_each_step_by_its_line_and_removing_the_block_deletes_it(client: TestClient, db_session: Session):
    page = concept(client, "Kahn")
    blocks = [line("f", "flowchart:: Topological sort"), line("a", "Queue the vertices with no incoming edge", 1), line("b", "Pop one and output it", 1)]
    save(client, page["id"], blocks)
    [chart] = charts_of(client, page["id"])
    first = {node["label"]: node["id"] for node in detail(client, chart["id"])["nodes"]}

    blocks[2] = line("b", "Pop a vertex and output it", 1)  # reworded
    blocks.append(line("c", "/io Remove its edges", 1))
    save(client, page["id"], blocks)
    after = {node["label"]: (node["id"], node["node_type"]) for node in detail(client, chart["id"])["nodes"]}
    assert after["Pop a vertex and output it"][0] == first["Pop one and output it"]  # the same step, so its recall history stays
    assert after["Remove its edges"][1] == "input_output"

    response = save(client, page["id"], [line("s", "Orders a DAG")])
    assert charts_of(client, page["id"]) == []
    undone = client.post(f"/workspace/history/{response.headers['X-Workspace-Action']}/undo", headers=OWNER)
    assert undone.status_code == 200, undone.text
    assert [item["id"] for item in charts_of(client, page["id"])] == [chart["id"]]


def test_lines_under_a_step_are_its_detailed_flowchart_and_arrow_kinds_and_stop(client: TestClient):
    page = concept(client, "Delivery")
    save(client, page["id"], [
        line("f", "flowchart:: Shipping a feature"),
        line("a", "Run tests", 1),
        line("a1", "Install dependencies", 2),
        line("a2", "Run the suite", 2),
        line("b", "Tests pass?", 1),
        line("b1", "PASS (success): Deploy", 2),
        line("b2", "FAIL (failure): Fix it", 2),
        line("b3", "(retry): Run tests", 2),
        line("c", "Deploy", 1),
        line("c1", "/stop", 2),
        line("d", "Fix it", 1),
    ])
    charts = charts_of(client, page["id"])
    top = next(chart for chart in charts if chart["source_block_id"] == "f")
    body = detail(client, top["id"])
    nodes, edges = shape(body)
    assert ("Tests pass?", "Deploy", "success", "PASS") in edges and ("Tests pass?", "Fix it", "failure", "FAIL") in edges
    assert ("Tests pass?", "Run tests", "retry", None) in edges
    assert not any(edge[0] == "Deploy" for edge in edges)  # /stop: nothing leaves it
    run = next(node for node in body["nodes"] if node["label"] == "Run tests")
    assert run["child_flowchart_id"] is not None
    assert shape(detail(client, run["child_flowchart_id"]))[0] == [("Install dependencies", "start"), ("Run the suite", "end")]


def test_canvas_flowcharts_are_written_on_their_concept_page_once_and_come_out_the_same(client: TestClient, db_session: Session):
    heap = concept(client, "Heap")
    chart = models.Flowchart(name="Heap insert", description="")
    db_session.add(chart)
    db_session.flush()
    add = models.FlowNode(flowchart_id=chart.id, label="Add at the end", node_type="start", x=10.0, y=20.0)
    check = models.FlowNode(flowchart_id=chart.id, label="Smaller than its parent?", node_type="decision", concept_id=heap["id"])
    swap = models.FlowNode(flowchart_id=chart.id, label="Swap with the parent", node_type="process")
    done = models.FlowNode(flowchart_id=chart.id, label="Done", node_type="end", description="It's a heap again")
    db_session.add_all([add, check, swap, done])
    db_session.flush()
    db_session.add_all([
        models.FlowEdge(flowchart_id=chart.id, source_node_id=add.id, target_node_id=check.id, edge_type="normal"),
        models.FlowEdge(flowchart_id=chart.id, source_node_id=check.id, target_node_id=swap.id, edge_type="yes", label="yes"),
        models.FlowEdge(flowchart_id=chart.id, source_node_id=check.id, target_node_id=done.id, edge_type="no"),
        models.FlowEdge(flowchart_id=chart.id, source_node_id=swap.id, target_node_id=check.id, edge_type="retry", label="again"),
    ])
    db_session.commit()
    before = shape(detail(client, chart.id))

    assert flowcharts_into_concepts(db_session) is True
    assert flowcharts_into_concepts(db_session) is False  # once
    made = client.get("/concepts").json()
    page = next(item for item in made if item["name"] == "Heap insert")  # no concept had its name: a new one
    texts = [block["text"] for block in client.get(f"/concepts/{page['id']}").json()["blocks"]]
    assert texts[0] == "flowchart:: Heap insert"
    assert f"Smaller than its parent? · [[c:{heap['id']}]]" in texts and "again (retry): Smaller than its parent?" in texts
    assert shape(detail(client, chart.id)) == before
    kept = next(node for node in detail(client, chart.id)["nodes"] if node["label"] == "Add at the end")
    assert (kept["id"], kept["x"], kept["y"]) == (add.id, 10.0, 20.0)  # same step, same place


def test_a_flowchart_written_in_a_note_is_built_there_and_mentions_list_it_once(client: TestClient, db_session: Session):
    queue = concept(client, "Priority Queue")
    note = client.post("/notes", json={"name": "Lecture"}, headers=OWNER).json()
    blocks = [
        line("s", "Shortest paths today"),
        line("f", "flowchart:: Dijkstra by hand"),
        line("a", f"Put the source in the [[c:{queue['id']}]]", 1),
        line("b", f"Pop the closest from the [[c:{queue['id']}]]", 1),
        line("c", "Done", 1),
        line("o", f"Also: a [[c:{queue['id']}]] is a heap underneath"),
    ]
    assert client.patch(f"/notes/{note['id']}", json={"blocks": blocks}, headers=OWNER).status_code == 200
    [chart] = [item for item in client.get("/flowcharts").json() if item["note_id"] == note["id"]]
    assert (chart["name"], chart["source_block_id"], chart["concept_id"]) == ("Dijkstra by hand", "f", None)
    assert len(detail(client, chart["id"])["nodes"]) == 3

    body = client.get(f"/concepts/{queue['id']}/mentions").json()
    [mention] = body["flowcharts"]
    assert (mention["flowchart_id"], mention["owner"], mention["owner_name"], mention["block_id"]) == (chart["id"], "note", "Lecture", "f")
    assert mention["lines"] == [[0, "/flowchart Dijkstra by hand"], [1, "Put the source in the Priority Queue"], [1, "Pop the closest from the Priority Queue"], [1, "Done"]]
    assert [item["block_id"] for item in body["notes"]] == ["o"]  # the flowchart's own lines aren't listed again
    assert body["steps"] == []  # nor its steps one by one

    # It stays the note's: turning canvas flowcharts into concept pages (at startup) leaves it alone.
    from app.flowchart_text import flowcharts_into_concepts
    assert flowcharts_into_concepts(db_session) is False
    assert client.get(f"/flowcharts/{chart['id']}").json()["flowchart"]["concept_id"] is None

    # Removing the block removes the flowchart.
    client.patch(f"/notes/{note['id']}", json={"blocks": [line("s", "Shortest paths today")]}, headers=OWNER)
    assert [item for item in client.get("/flowcharts").json() if item["note_id"] == note["id"]] == []


def test_chains_nested_branches_and_back_to(client: TestClient):
    page = concept(client, "Binary search")
    save(client, page["id"], [
        line("f", "flowchart:: Binary search"),
        line("a", "Set low and high to the ends -> Look at the middle", 1),
        line("q", "Is it the target?", 1),
        line("y", "yes -> Found it", 2),
        line("n", "no -> Target smaller?", 2),
        line("ny", "yes -> Move high below the middle -> back to middle", 3),
        line("nn", "no -> Move low above the middle -> back to middle", 3),
    ])
    [chart] = charts_of(client, page["id"])
    nodes, edges = shape(detail(client, chart["id"]))
    assert nodes == sorted([
        ("Set low and high to the ends", "start"), ("Look at the middle", "process"), ("Is it the target?", "decision"),
        ("Found it", "end"), ("Target smaller?", "decision"), ("Move high below the middle", "process"), ("Move low above the middle", "process"),
    ])
    assert sorted(edges) == sorted([
        ("Set low and high to the ends", "Look at the middle", "normal", None),
        ("Look at the middle", "Is it the target?", "normal", None),
        ("Is it the target?", "Found it", "yes", "yes"),
        ("Is it the target?", "Target smaller?", "no", "no"),
        ("Target smaller?", "Move high below the middle", "yes", "yes"),
        ("Target smaller?", "Move low above the middle", "no", "no"),
        ("Move high below the middle", "Look at the middle", "normal", None),  # back to middle
        ("Move low above the middle", "Look at the middle", "normal", None),
    ])
    # Rewording a chain keeps its steps (recall history) by the line and the place in it.
    ids = {node["label"]: node["id"] for node in detail(client, chart["id"])["nodes"]}
    save(client, page["id"], [
        line("f", "flowchart:: Binary search"),
        line("a", "Set low and high to the ends -> Look in the middle", 1),
        line("q", "Is it the target?", 1),
        line("y", "yes -> Found it", 2),
    ])
    after = {node["label"]: node["id"] for node in detail(client, chart["id"])["nodes"]}
    assert after["Look in the middle"] == ids["Look at the middle"]
