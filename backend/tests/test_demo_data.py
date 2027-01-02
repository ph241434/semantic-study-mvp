"""The demo vault looks like months of real use, stays in its own vault, and rebuilds cleanly."""

from collections import Counter
from datetime import date, datetime

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import models
from app.database import current_vault
from app.demo_data import DEMO_VAULT, build_demo
from app.recall_service import concept_recall_list


def test_the_demo_vault_is_lived_in_kept_apart_and_rebuildable(client: TestClient, db_session: Session):
    db_session.add(models.Vault(id=1, name="My vault", sort_order=0))
    db_session.commit()
    mine = client.post("/notes", json={"name": "My own note"}).json()

    first = build_demo(db_session, date(2026, 11, 4))
    demo = db_session.query(models.Vault).filter_by(name=DEMO_VAULT).one()
    headers = {"X-Vault": str(demo.id)}

    journal = client.get("/journal", headers=headers).json()
    months = {item["journal_date"][:7] for item in journal if item["journal_date"]}
    assert len([item for item in journal if item["journal_date"]]) > 100 and len(months) >= 9  # most of a year
    assert any(item["journal_date"] is None for item in journal)  # general notes too
    openings = Counter(item["first_line"] for item in journal if item["first_line"])
    assert openings.most_common(1)[0][1] <= 3 and len(openings) > len(journal) * 0.75  # the Journal list doesn't repeat itself
    assert sum(item["send_count"] for item in journal) == 3  # ◇ and + lines still waiting
    assert all(item["folder_id"] is None for item in client.get("/notes", headers=headers).json())  # notes live only in the Journal

    # Every flowchart is written on a concept page; the Knapsack page has one typed as text.
    charts = client.get("/flowcharts", headers=headers).json()
    assert charts and all(chart["concept_id"] is not None or chart["note_id"] is not None for chart in charts)
    knapsack = next(item for item in client.get("/concepts", headers=headers).json() if item["name"] == "Knapsack Problem")
    table = next(chart for chart in charts if chart["name"] == "Filling the table")
    assert table["concept_id"] == knapsack["id"]
    body = client.get(f"/flowcharts/{table['id']}", headers=headers).json()
    assert len(body["nodes"]) == 8 and any(node["node_type"] == "decision" for node in body["nodes"])
    # And a journal note has one written in it.
    in_note = next(chart for chart in client.get("/flowcharts", headers=headers).json() if chart["name"] == "Kahn's algorithm" and chart["note_id"])
    assert len(client.get(f"/flowcharts/{in_note['id']}", headers=headers).json()["nodes"]) == 8  # six written steps and the two ends its branches make

    entries = client.get("/knowledge", headers=headers).json()
    concepts = client.get("/concepts", headers=headers).json()
    assert len(concepts) >= 30
    filed = {entry["concept_id"] for entry in entries if entry["entry_type"] == "concept"}
    assert {concept["id"] for concept in concepts} <= filed  # every concept has a concept file
    assert any(entry["is_new"] for entry in entries)
    charts = client.get("/flowcharts", headers=headers).json()
    assert len(charts) >= 8 and any(chart["used_by_count"] for chart in charts)  # one opens a detailed flowchart
    assert client.get("/relationships", headers=headers).json()
    assert len(client.get("/workspace/trash", headers=headers).json()) == 2
    promoted = next(concept for concept in concepts if concept["name"] == "Dijkstra's Algorithm")
    assert client.get(f"/origins/concept/{promoted['id']}", headers=headers).json()["journal_date"]

    # Its attributes are the student's own: chosen ones to start from, and others made up for a subject.
    assert next(item for item in client.get("/vaults").json() if item["name"] == DEMO_VAULT)["attributes"] == ["in my words", "question", "watch out"]
    texts = [block["text"] for concept in concepts for block in concept["blocks"]]
    assert any(text.startswith("runtime:: ") for text in texts) and any(text.startswith("how I use it:: ") for text in texts)
    assert promoted["description"].startswith("Shortest paths from one source")

    # They use recall on some of them: a short list is due, most aren't.
    token = current_vault.set(demo.id)
    try:
        asked = concept_recall_list(db_session, datetime(2026, 11, 4, 20, 0).astimezone())
    finally:
        current_vault.reset(token)
    assert len(asked) >= 30 and 3 <= sum(1 for item in asked if item.due) <= len(asked) / 2
    answers = db_session.query(models.ConceptAnswerMemory).count()
    assert answers > 30

    # And have graded their answers all along, so the dashboard has a year to show, mostly remembered.
    report = client.get("/recall/dashboard?days=364", headers=headers).json()
    totals = report["totals"]
    assert sum(totals.values()) > 150 and all(totals.values()) and totals["again"] / sum(totals.values()) < 0.25
    reviews = db_session.query(models.ConceptAnswerReview).count()

    # Rebuilding gives the same demo, and never touches anyone's own vault.
    assert build_demo(db_session, date(2026, 11, 4)) == first
    assert db_session.query(models.ConceptAnswerMemory).count() == answers
    assert db_session.query(models.ConceptAnswerReview).count() == reviews
    assert len(client.get("/concepts", headers=headers).json()) == len(concepts)
    assert [note["id"] for note in client.get("/notes").json()] == [mine["id"]]
    assert client.get("/concepts").json() == []
