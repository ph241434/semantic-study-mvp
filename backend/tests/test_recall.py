from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import models, schemas
from app.crud import create_concept
from app.recall_service import add_flowchart, recall_plan, recommendations, record_result, record_views, review_list


NOW = datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc)


def make_flowchart(client: TestClient, name: str = "Chart") -> dict:
    response = client.post("/flowcharts", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()


def make_node(client: TestClient, flowchart_id: int, label: str, **extra) -> dict:
    response = client.post(f"/flowcharts/{flowchart_id}/nodes", json={"label": label, **extra})
    assert response.status_code == 201, response.text
    return response.json()


def events(db_session: Session, node_id: int) -> list[str]:
    rows = db_session.query(models.FlowNodeMemoryEvent).filter_by(node_id=node_id).order_by(models.FlowNodeMemoryEvent.id)
    return [row.kind for row in rows]


def memory(db_session: Session, node_id: int) -> models.FlowNodeMemory:
    return db_session.query(models.FlowNodeMemory).filter_by(node_id=node_id).one()


def test_views_are_logged_and_deduplicated(client: TestClient, db_session: Session):
    chart = make_flowchart(client)
    node = make_node(client, chart["id"], "Hash the password")

    record_views(db_session, [node["id"]], NOW)
    record_views(db_session, [node["id"]], NOW + timedelta(minutes=2))
    record_views(db_session, [node["id"]], NOW + timedelta(minutes=6))

    assert events(db_session, node["id"]) == ["view", "view"]
    assert memory(db_session, node["id"]).last_viewed_at.replace(tzinfo=timezone.utc) == NOW + timedelta(minutes=6)


def test_views_endpoint_ignores_trashed_and_unknown_nodes(client: TestClient, db_session: Session):
    chart = make_flowchart(client)
    kept = make_node(client, chart["id"], "Kept")
    trashed = make_node(client, chart["id"], "Trashed")
    assert client.delete(f"/flow-nodes/{trashed['id']}").status_code == 204

    response = client.post("/recall/views", json={"node_ids": [kept["id"], trashed["id"], 9999]})

    assert response.status_code == 204
    assert events(db_session, kept["id"]) == ["view"]
    assert events(db_session, trashed["id"]) == []


def test_knew_lengthens_interval_and_missed_resets_it(client: TestClient, db_session: Session):
    chart = make_flowchart(client)
    node = make_node(client, chart["id"], "Verify the signature")

    first = record_result(db_session, node["id"], True, NOW)
    assert first.review_interval_days > 3
    assert (first.knew_count, first.missed_count) == (1, 0)

    second = record_result(db_session, node["id"], False, NOW + timedelta(days=1))
    assert second.review_interval_days == 1
    assert (second.knew_count, second.missed_count) == (1, 1)
    assert events(db_session, node["id"]) == ["knew", "missed"]


def test_results_endpoint(client: TestClient):
    chart = make_flowchart(client)
    node = make_node(client, chart["id"], "Step")

    response = client.post("/recall/results", json={"node_id": node["id"], "knew": True})
    assert response.status_code == 200, response.text
    assert response.json()["knew_count"] == 1
    assert client.post("/recall/results", json={"node_id": 9999, "knew": True}).status_code == 404


def test_plan_hides_most_faded_steps_and_skips_start_and_end(client: TestClient, db_session: Session):
    chart = make_flowchart(client)
    start = make_node(client, chart["id"], "Start", node_type="start")
    steps = [make_node(client, chart["id"], f"Step {index}") for index in range(10)]
    end = make_node(client, chart["id"], "End", node_type="end")

    # Everything but steps 3 and 7 was looked at just now; those two were last seen long ago.
    record_views(db_session, [node["id"] for node in steps], NOW - timedelta(days=30))
    record_views(db_session, [node["id"] for node in steps if node not in (steps[3], steps[7])] + [start["id"], end["id"]], NOW)

    plan = recall_plan(db_session, chart["id"], NOW)

    assert len(plan.hidden_node_ids) == 3
    assert {steps[3]["id"], steps[7]["id"]} <= set(plan.hidden_node_ids)
    assert start["id"] not in plan.hidden_node_ids and end["id"] not in plan.hidden_node_ids
    due = {state.node_id for state in plan.nodes if state.due}
    assert due == {steps[3]["id"], steps[7]["id"]}


def test_plan_hides_at_least_one_and_at_most_eight(client: TestClient, db_session: Session):
    small = make_flowchart(client, "Small")
    only = make_node(client, small["id"], "Begin", node_type="start")
    assert recall_plan(db_session, small["id"], NOW).hidden_node_ids == [only["id"]]

    large = make_flowchart(client, "Large")
    for index in range(40):
        make_node(client, large["id"], f"Step {index}")
    assert len(recall_plan(db_session, large["id"], NOW).hidden_node_ids) == 8

    assert client.get("/recall/flowcharts/9999/plan").status_code == 404


def test_recommendations_need_every_step_to_be_due(client: TestClient, db_session: Session):
    concept = create_concept(db_session, schemas.ConceptCreate(name="Hashing"))
    stale = make_flowchart(client, "Stale")
    stale_a = make_node(client, stale["id"], "A", concept_id=concept.id)
    stale_b = make_node(client, stale["id"], "B", concept_id=concept.id)
    fresh = make_flowchart(client, "Fresh")
    fresh_a = make_node(client, fresh["id"], "A")
    fresh_b = make_node(client, fresh["id"], "B")
    never = make_flowchart(client, "Never opened")
    make_node(client, never["id"], "A")

    for chart in (stale, fresh, never):
        add_flowchart(db_session, chart["id"])
    record_views(db_session, [stale_a["id"], stale_b["id"], fresh_a["id"]], NOW - timedelta(days=10))
    record_views(db_session, [fresh_b["id"]], NOW - timedelta(hours=1))

    result = recommendations(db_session, NOW)

    assert [item.flowchart_id for item in result] == [stale["id"]]
    assert result[0].name == "Stale"
    assert [item.name for item in result[0].concepts] == ["Hashing"]


def test_recommendations_endpoint_skips_trashed_flowcharts(client: TestClient, db_session: Session):
    chart = make_flowchart(client, "Old")
    node = make_node(client, chart["id"], "A")
    assert client.post(f"/recall/flowcharts/{chart['id']}").status_code == 204
    record_views(db_session, [node["id"]], NOW - timedelta(days=60))
    assert [item["flowchart_id"] for item in client.get("/recall/recommendations").json()] == [chart["id"]]

    assert client.delete(f"/flowcharts/{chart['id']}").status_code == 204
    assert client.get("/recall/recommendations").json() == []
    assert client.get("/recall/review-list").json() == []


def test_review_list_ranks_every_flowchart_by_need_even_when_not_due(client: TestClient, db_session: Session):
    concept = create_concept(db_session, schemas.ConceptCreate(name="Graphs"))
    fresh = make_flowchart(client, "Fresh")
    fresh_node = make_node(client, fresh["id"], "A")
    fading = make_flowchart(client, "Fading")
    fading_nodes = [make_node(client, fading["id"], label, concept_id=concept.id) for label in "AB"]
    stale = make_flowchart(client, "Stale")
    stale_node = make_node(client, stale["id"], "A")
    never = make_flowchart(client, "Never opened")
    make_node(client, never["id"], "A")
    empty = make_flowchart(client, "Empty")  # no steps: nothing to forget yet
    untracked = make_flowchart(client, "Not added")
    untracked_node = make_node(client, untracked["id"], "A")
    for chart in (fresh, fading, stale, never, empty):
        add_flowchart(db_session, chart["id"])

    record_views(db_session, [fresh_node["id"]], NOW)
    record_views(db_session, [untracked_node["id"]], NOW - timedelta(days=30))  # logged, but never listed
    record_views(db_session, [node["id"] for node in fading_nodes], NOW - timedelta(days=2))  # interval 3: not due yet
    record_views(db_session, [stale_node["id"]], NOW - timedelta(days=9))

    items = review_list(db_session, NOW)

    assert [item.name for item in items] == ["Never opened", "Stale", "Fading", "Empty", "Fresh"]
    by_name = {item.name: item for item in items}
    assert by_name["Fresh"].need == 0
    assert (by_name["Empty"].need, by_name["Empty"].total_steps, by_name["Empty"].due) == (0, 0, False)
    assert 0 < by_name["Fading"].need < 0.5 and not by_name["Fading"].due
    assert by_name["Fading"].due_steps == 0 and by_name["Fading"].seen_steps == 2
    assert [item.name for item in by_name["Fading"].concepts] == ["Graphs"]
    assert by_name["Stale"].due and by_name["Stale"].need > 0.5
    assert by_name["Never opened"].need == 1 and not by_name["Never opened"].due
    assert by_name["Never opened"].last_seen_at is None and by_name["Never opened"].seen_steps == 0

    # Recommendations are exactly the due part of the list.
    assert [item.flowchart_id for item in recommendations(db_session, NOW)] == [stale["id"]]


def test_nothing_is_listed_until_added_and_history_survives_removal(client: TestClient, db_session: Session):
    chart = make_flowchart(client, "Chart")
    node = make_node(client, chart["id"], "A")
    record_views(db_session, [node["id"]], NOW - timedelta(days=30))
    assert review_list(db_session, NOW) == [] and recommendations(db_session, NOW) == []

    add_flowchart(db_session, chart["id"])
    add_flowchart(db_session, chart["id"])  # adding twice is harmless
    assert db_session.query(models.RecallFlowchart).count() == 1
    assert [item.due for item in review_list(db_session, NOW)] == [True]

    assert client.delete(f"/recall/flowcharts/{chart['id']}").status_code == 204
    assert review_list(db_session, NOW) == []
    assert client.post(f"/recall/flowcharts/{chart['id']}").status_code == 204
    restored = review_list(db_session, NOW)[0]
    assert restored.due and restored.last_seen_at.replace(tzinfo=timezone.utc) == NOW - timedelta(days=30)

    assert client.post("/recall/flowcharts/9999").status_code == 404


def test_review_list_endpoint(client: TestClient):
    chart = make_flowchart(client, "Chart")
    make_node(client, chart["id"], "A")
    assert client.get("/recall/review-list").json() == []
    client.post(f"/recall/flowcharts/{chart['id']}")
    response = client.get("/recall/review-list")
    assert response.status_code == 200, response.text
    assert response.json()[0] | {"concepts": []} == {
        "flowchart_id": chart["id"], "name": "Chart", "need": 1.0, "due": False, "due_steps": 1,
        "seen_steps": 0, "total_steps": 1, "last_seen_at": None, "concepts": [],
    }
