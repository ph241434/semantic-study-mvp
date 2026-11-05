"""The demo vault looks like months of real use, stays in its own vault, and rebuilds cleanly."""

from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import models
from app.demo_data import DEMO_VAULT, build_demo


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
    assert sum(item["send_count"] for item in journal) == 3  # ◇ and + lines still waiting
    # Notes are filed by the concepts they share: subject notes land in their folders, a mixed one waits unsorted.
    notes = client.get("/notes", headers=headers).json()
    folder_names = {entry["id"]: entry["name"] for entry in client.get("/knowledge", headers=headers).json() if entry["entry_type"] == "folder"}
    filed = {folder_names.get(item["folder_id"]) for item in notes if item["folder_id"] is not None}
    assert {"Graphs", "Dynamic Programming", "Cryptography", "Linear Algebra", "Reading", "Career"} <= filed
    assert next(item for item in notes if item["name"] == "Internship applications")["filed_by_hand"] is True
    unsorted = [item for item in client.get("/notes", params={"files": True}, headers=headers).json() if item["folder_id"] is None]
    assert unsorted  # not sure where these go
    assert len(notes) > len(client.get("/notes", params={"files": True}, headers=headers).json())  # notes citing nothing: only the Journal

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

    # Rebuilding gives the same demo, and never touches anyone's own vault.
    assert build_demo(db_session, date(2026, 11, 4)) == first
    assert len(client.get("/concepts", headers=headers).json()) == len(concepts)
    assert [note["id"] for note in client.get("/notes").json()] == [mine["id"]]
    assert client.get("/concepts").json() == []
