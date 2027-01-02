from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import models, schemas
from app.crud import create_concept
from app.recall_report import recall_dashboard
from app.recall_service import add_flowchart, concept_recall, concept_recall_list, recall_plan, recommendations, record_concept_result, record_result, record_views, review_list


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


# --- concepts -----------------------------------------------------------------------------------------------------------

NOON = datetime(2026, 11, 10, 12, 0).astimezone()  # midday here, so a day either way is a day on this calendar


def make_page(client: TestClient, db: Session, name: str, lines: list[str], created: datetime = NOON - timedelta(days=30)) -> int:
    """A concept page; a line's leading tabs are its depth."""
    blocks = [{"id": f"b{index}", "text": line.lstrip("\t"), "depth": len(line) - len(line.lstrip("\t")), "collapsed": False, "style": "text"} for index, line in enumerate(lines)]
    response = client.post("/workspace/concepts", json={"name": name, "blocks": blocks})
    assert response.status_code == 201, response.text
    db.query(models.Concept).filter_by(id=response.json()["id"]).update({"created_at": created})
    db.commit()
    return response.json()["id"]


def ask_about(client: TestClient, *names: str) -> None:
    client.get("/vaults")  # the first notebook is made on demand
    assert client.patch("/vaults/1", json={"recall_attributes": list(names)}).json()["recall_attributes"] == list(names)


def due(db: Session, concept_id: int, now: datetime) -> dict[str, bool]:
    return {item.attribute: item.due for item in concept_recall(db, concept_id, now).questions}


def test_recall_asks_only_about_the_attributes_chosen_for_it(client: TestClient, db_session: Session):
    bfs = make_page(client, db_session, "BFS", [
        "Explores level by level", "Runtime:: $O(V + E)$", "\tbecause every edge is looked at once", "watch out::", "exam:: always",
        "in my words:: Rings in a pond", "\texam:: likely", "\t\tasked in 2024", "\tspreading out",
        "watch out:: Mark a node when you add it", "flowchart:: How it runs", "\truntime:: not an answer",
    ])
    empty = make_page(client, db_session, "Heap", ["watch out::"])

    assert client.get("/recall/concepts").json() == []  # nothing is asked until some are chosen
    assert client.get(f"/recall/concepts/{bfs}").json()["questions"] == []

    ask_about(client, "in my words", "runtime", "watch out")
    asked = client.get(f"/recall/concepts/{bfs}").json()
    assert asked["name"] == "BFS"
    assert [(item["attribute"], [(line["depth"], line["text"]) for line in item["lines"]]) for item in asked["questions"]] == [
        ("Runtime", [(0, "$O(V + E)$"), (1, "because every edge is looked at once")]),
        ("watch out", [(0, "Mark a node when you add it")]),
        ("in my words", [(0, "Rings in a pond"), (1, "spreading out")]),
    ]
    # A name with nothing written under it isn't a question.
    assert [item["concept_id"] for item in client.get("/recall/concepts").json()] == [bfs]
    assert client.get(f"/recall/concepts/{empty}").json()["questions"] == []
    assert client.get("/recall/concepts/9999").status_code == 404


def test_an_answer_is_due_again_after_its_own_interval(client: TestClient, db_session: Session):
    ask_about(client, "runtime", "exam")
    page = make_page(client, db_session, "BFS", ["runtime:: $O(V + E)$", "exam:: always"], created=NOON)
    assert due(db_session, page, NOON + timedelta(hours=2)) == {"runtime": False, "exam": False}  # written today
    assert due(db_session, page, NOON + timedelta(days=1)) == {"runtime": True, "exam": True}

    record_concept_result(db_session, page, "Runtime", "GOOD", NOON + timedelta(days=1))
    record_concept_result(db_session, page, "exam", "AGAIN", NOON + timedelta(days=1))
    assert due(db_session, page, NOON + timedelta(days=1)) == {"runtime": False, "exam": False}
    # Missed comes back the next day, even a little earlier in it; known waits longer.
    assert due(db_session, page, NOON + timedelta(days=2, hours=-3)) == {"runtime": False, "exam": True}
    assert due(db_session, page, NOON + timedelta(days=3)) == {"runtime": True, "exam": True}


def test_testing_again_early_does_not_stretch_the_interval(client: TestClient, db_session: Session):
    ask_about(client, "runtime")
    page = make_page(client, db_session, "BFS", ["runtime:: $O(V + E)$"])
    for _again in range(5):
        record_concept_result(db_session, page, "runtime", "GOOD", NOON)
    row = db_session.query(models.ConceptAnswerMemory).one()
    assert (row.review_interval_days, row.knew_count) == (2, 5)
    record_concept_result(db_session, page, "runtime", "GOOD", NOON + timedelta(days=2))
    assert row.review_interval_days == 4
    record_concept_result(db_session, page, "runtime", "AGAIN", NOON + timedelta(days=3))
    assert row.review_interval_days == 1


def test_the_longest_overdue_come_first_and_new_ones_after(client: TestClient, db_session: Session):
    ask_about(client, "runtime")
    pages = {name: make_page(client, db_session, name, ["runtime:: fast"], created=NOON - timedelta(days=age)) for name, age in (("Newer", 5), ("Older", 9), ("Known", 20), ("Slipping", 20), ("Late", 20))}
    record_concept_result(db_session, pages["Known"], "runtime", "GOOD", NOON)
    record_concept_result(db_session, pages["Slipping"], "runtime", "GOOD", NOON - timedelta(days=3))
    record_concept_result(db_session, pages["Late"], "runtime", "GOOD", NOON - timedelta(days=9))

    listed = concept_recall_list(db_session, NOON)
    assert [(item.name, item.due) for item in listed] == [("Late", 1), ("Slipping", 1), ("Older", 1), ("Newer", 1), ("Known", 0)]


def test_concept_answers_are_saved_outside_undo_and_leave_with_the_concept(client: TestClient, db_session: Session):
    ask_about(client, "runtime")
    page = make_page(client, db_session, "BFS", ["runtime:: fast", "exam:: always"])
    actions = db_session.query(models.WorkspaceAction).count()
    headers = {"X-Workspace-Session": "tab"}
    assert client.post(f"/recall/concepts/{page}/results", json={"attribute": "RUNTIME", "grade": "GOOD"}, headers=headers).status_code == 204
    assert client.post(f"/recall/concepts/{page}/results", json={"attribute": "exam", "grade": "GOOD"}).status_code == 404  # not chosen
    assert client.post("/recall/concepts/9999/results", json={"attribute": "runtime", "grade": "GOOD"}).status_code == 404
    assert db_session.query(models.WorkspaceAction).count() == actions

    # In Trash it isn't asked about; restored, it keeps what was learned.
    batch = client.delete(f"/workspace/concepts/{page}")
    assert batch.status_code == 204
    assert client.get("/recall/concepts").json() == []
    assert client.post(f"/workspace/trash/{client.get('/workspace/trash').json()[0]['id']}/restore").status_code == 200
    assert client.get(f"/recall/concepts/{page}").json()["questions"][0]["last_tested_at"]

    assert client.delete(f"/concepts/{page}").status_code == 204
    if db_session.query(models.Concept).execution_options(include_deleted=True).filter_by(id=page).first() is None:
        assert db_session.query(models.ConceptAnswerMemory).count() == 0
        assert db_session.query(models.ConceptAnswerReview).count() == 0


def test_each_notebook_chooses_its_own(client: TestClient, db_session: Session):
    ask_about(client, "runtime")
    other = client.post("/vaults", json={"name": "Biology"}).json()
    assert other["recall_attributes"] == []
    headers = {"X-Vault": str(other["id"])}
    client.post("/workspace/concepts", json={"name": "Cell", "blocks": [{"id": "a", "text": "runtime:: n/a", "depth": 0, "collapsed": False}]}, headers=headers)
    assert client.get("/recall/concepts", headers=headers).json() == []
    assert client.get("/recall/concepts").json() == []  # nor is another notebook's concept in this one


def test_each_grade_says_when_the_answer_comes_back_and_keeps_to_it(client: TestClient, db_session: Session):
    ask_about(client, "runtime")
    page = make_page(client, db_session, "BFS", ["runtime:: fast"])
    intervals = lambda now: concept_recall(db_session, page, now).questions[0].intervals  # noqa: E731
    assert intervals(NOON) == {"AGAIN": 1, "HARD": 1, "GOOD": 2, "EASY": 3}

    record_concept_result(db_session, page, "runtime", "EASY", NOON)
    assert due(db_session, page, NOON + timedelta(days=2)) == {"runtime": False}
    assert due(db_session, page, NOON + timedelta(days=3)) == {"runtime": True}

    # Harder answers come back sooner, and what was offered is what is saved.
    now = NOON + timedelta(days=3)
    offered = intervals(now)
    assert offered["AGAIN"] < offered["HARD"] < offered["GOOD"] < offered["EASY"]
    record_concept_result(db_session, page, "runtime", "HARD", now)
    row = db_session.query(models.ConceptAnswerMemory).one()
    assert (row.review_interval_days, row.knew_count, row.missed_count) == (offered["HARD"], 2, 0)

    # Before it is due only Again changes anything, and the buttons say so.
    early = intervals(now + timedelta(days=1))
    assert early == {"AGAIN": 1, "HARD": offered["HARD"], "GOOD": offered["HARD"], "EASY": offered["HARD"]}

    logged = db_session.query(models.ConceptAnswerReview).order_by(models.ConceptAnswerReview.id).all()
    assert [(item.attribute, item.grade, item.interval_days) for item in logged] == [("runtime", "EASY", 3), ("runtime", "HARD", offered["HARD"])]
    for bad in ({"grade": "MAYBE"}, {"knew": True}):
        assert client.post(f"/recall/concepts/{page}/results", json={"attribute": "runtime", **bad}).status_code == 422


# --- the dashboard ------------------------------------------------------------------------------------------------------


def grades(item) -> tuple[int, int, int, int]:
    return item.again, item.hard, item.good, item.easy


def test_the_dashboard_counts_reviews_by_day_attribute_and_concept(client: TestClient, db_session: Session):
    ask_about(client, "Runtime", "exam")
    bfs = make_page(client, db_session, "BFS", ["Runtime:: fast", "exam:: always"])
    heap = make_page(client, db_session, "Heap", ["Runtime:: $O(\\log n)$"])
    make_page(client, db_session, "Queue", ["Runtime:: constant"])  # never reviewed
    make_page(client, db_session, "Plain", ["nothing asked here"])
    record_concept_result(db_session, heap, "Runtime", "GOOD", NOON - timedelta(days=40))  # before the 30 days
    record_concept_result(db_session, bfs, "Runtime", "AGAIN", NOON - timedelta(days=29))  # the first of them
    record_concept_result(db_session, bfs, "Runtime", "HARD", NOON - timedelta(days=1))
    record_concept_result(db_session, bfs, "exam", "GOOD", NOON)
    record_concept_result(db_session, heap, "Runtime", "EASY", NOON)

    report = recall_dashboard(db_session, 30, NOON)
    assert (report.days, grades(report.totals), report.reviewed_today) == (30, (1, 1, 1, 1), 2)
    assert len(report.periods) == 30 and report.periods[-1].start == report.periods[-1].end == NOON.date()
    assert grades(report.periods[0]) == (1, 0, 0, 0) and grades(report.periods[-2]) == (0, 1, 0, 0) and grades(report.periods[-1]) == (0, 0, 1, 1)
    assert [(item.attribute, grades(item)) for item in report.attributes] == [("Runtime", (1, 1, 0, 1)), ("exam", (0, 0, 1, 0))]

    # Least remembered first; one not reviewed yet last; one recall has nothing to ask about isn't listed.
    assert [(item.name, grades(item), item.total, item.due) for item in report.concepts] == [
        ("BFS", (1, 1, 1, 0), 2, 1), ("Heap", (0, 0, 0, 1), 1, 0), ("Queue", (0, 0, 0, 0), 1, 1),
    ]
    assert report.concepts[2].last_reviewed_at is None and report.concepts[1].next_due > NOON.date()
    assert (report.due_answers, report.due_concepts, report.due_soon) == (2, 2, 2)

    # Longer stretches go by whole weeks, ending today, and lose nothing.
    weeks = recall_dashboard(db_session, 90, NOON)
    assert weeks.days == 91 and len(weeks.periods) == 13
    assert all((item.end - item.start).days == 6 for item in weeks.periods) and weeks.periods[-1].end == NOON.date()
    assert grades(weeks.totals) == (1, 1, 2, 1) == tuple(sum(column) for column in zip(*(grades(item) for item in weeks.periods)))


def test_the_dashboard_keeps_to_this_notebook_and_out_of_trash(client: TestClient, db_session: Session):
    ask_about(client, "runtime")
    empty = client.get("/recall/dashboard").json()
    assert empty["concepts"] == [] and empty["totals"] == {"again": 0, "hard": 0, "good": 0, "easy": 0} and len(empty["periods"]) == 30
    page = make_page(client, db_session, "BFS", ["runtime:: fast"])
    assert client.post(f"/recall/concepts/{page}/results", json={"attribute": "runtime", "grade": "HARD"}).status_code == 204
    assert client.get("/recall/dashboard?days=7").json()["totals"]["hard"] == 1

    other = client.post("/vaults", json={"name": "Biology"}).json()
    assert client.get("/recall/dashboard", headers={"X-Vault": str(other["id"])}).json()["totals"]["hard"] == 0

    client.delete(f"/workspace/concepts/{page}")
    trashed = client.get("/recall/dashboard").json()
    assert trashed["totals"]["hard"] == 0 and trashed["concepts"] == []
    client.post(f"/workspace/trash/{client.get('/workspace/trash').json()[0]['id']}/restore")
    assert client.get("/recall/dashboard").json()["totals"]["hard"] == 1
    assert client.get("/recall/dashboard?days=5").status_code == 422
