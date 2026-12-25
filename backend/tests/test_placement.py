"""Concepts file themselves by their connections; new arrivals stay marked until opened."""

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import models
from app.promote_service import file_unfiled_concepts


OWNER = {"X-Workspace-Session": "placement-test"}


def b(block_id: str, text: str, depth: int = 0, kind: str | None = None, style: str | None = None) -> dict:
    block = {"id": block_id, "text": text, "depth": depth, "collapsed": False}
    if kind:
        block["kind"] = kind
    if style:
        block["style"] = style
    return block


def folder(client: TestClient, name: str, parent_id: int | None = None) -> dict:
    return client.post("/knowledge", json={"name": name, "parent_id": parent_id}, headers=OWNER).json()


def concept(client: TestClient, name: str, **payload) -> dict:
    response = client.post("/workspace/concepts", json={"name": name, **payload}, headers=OWNER)
    assert response.status_code == 201, response.text
    return response.json()


def move(client: TestClient, concept_id: int, folder_id: int) -> None:
    assert client.post(f"/workspace/concepts/{concept_id}/move", json={"folder_id": folder_id}, headers=OWNER).status_code == 200


def file_of(client: TestClient, concept_id: int) -> dict:
    files = [entry for entry in client.get("/knowledge").json() if entry["concept_id"] == concept_id]
    assert len(files) == 1, files
    return files[0]


def names(client: TestClient) -> dict[int, str]:
    return {entry["id"]: entry["name"] for entry in client.get("/knowledge").json()}


def test_a_cited_concept_is_filed_where_its_connections_live_and_marked_new(client: TestClient):
    graphs = folder(client, "Graph Algorithms")
    dijkstra = concept(client, "Dijkstra")
    move(client, dijkstra["id"], graphs["id"])
    # A relationship counts double; being cited nearby counts once.
    created = concept(client, "Bellman-Ford", relation={"type": "contrasts with", "target_id": dijkstra["id"]})
    entry = file_of(client, created["id"])
    assert (entry["parent_id"], entry["is_new"]) == (graphs["id"], True)
    nearby = concept(client, "Johnson", near=[dijkstra["id"]])
    assert file_of(client, nearby["id"])["parent_id"] == graphs["id"]
    # Nothing connected: the Inbox, made on first use.
    loner = concept(client, "Tea")
    assert names(client)[file_of(client, loner["id"])["parent_id"]] == "Inbox"


def test_connections_only_in_the_inbox_become_a_cluster_named_after_the_hub(client: TestClient):
    chain = concept(client, "Hash chain")  # no connections: Inbox
    inbox = file_of(client, chain["id"])["parent_id"]
    response = client.post("/workspace/concepts", json={"name": "Merkle tree", "relation": {"type": "uses", "target_id": chain["id"]}}, headers=OWNER)
    assert response.headers["X-Workspace-Notice"] == "Grouped%202%20concepts%20into%20Hash%20chain"
    merkle = response.json()
    cluster = file_of(client, merkle["id"])["parent_id"]
    assert names(client)[cluster] == "Hash chain" and cluster != inbox
    assert file_of(client, chain["id"])["parent_id"] == cluster  # moved out of the Inbox with it

    # One undo takes the cluster back apart.
    action = response.headers["X-Workspace-Action"]
    assert client.post(f"/workspace/history/{action}/undo", headers=OWNER).status_code == 200
    assert file_of(client, chain["id"])["parent_id"] == inbox
    assert "Hash chain" not in [entry["name"] for entry in client.get("/knowledge").json() if entry["entry_type"] == "folder"]


def test_sending_a_concept_files_it_automatically_unless_a_place_is_chosen(client: TestClient):
    crypto = folder(client, "Cryptography")
    public = concept(client, "Public Key")
    move(client, public["id"], crypto["id"])
    note = client.post("/journal/today", json={"date": "2026-11-04"}, headers=OWNER).json()
    blocks = [
        b("s", "Key Pair", 0, "send", "text"), b("c", f"contains:: [[c:{public['id']}]]", 1, style="text"),
        b("t", "Plaintext", 0, "send"),
    ]
    client.patch(f"/notes/{note['id']}", json={"blocks": blocks})
    assert client.get(f"/notes/{note['id']}/blocks/s/suggestion").json()["concept_place"] == "Cryptography"

    sent = client.post(f"/notes/{note['id']}/promote", json={"block_id": "s", "kind": "concept"}, headers=OWNER).json()
    assert sent["folder_id"] == crypto["id"]
    page = client.get(f"/concepts/{sent['item_id']}").json()
    assert page["blocks"] == [b(page["blocks"][0]["id"], f"contains:: [[c:{public['id']}]]", style="text")]  # the mark dropped, text kept as text
    # Explicitly the Inbox: auto off and no folder.
    inboxed = client.post(f"/notes/{note['id']}/promote", json={"block_id": "t", "kind": "concept", "auto": False}, headers=OWNER).json()
    assert names(client)[inboxed["folder_id"]] == "Inbox"


def test_opening_something_clears_new_without_touching_undo(client: TestClient):
    note = client.post("/journal/today", json={"date": "2026-11-04"}, headers=OWNER).json()
    client.patch(f"/notes/{note['id']}", json={"blocks": [b("f", "Make tea", 0, "send"), b("s1", "Boil", 1), b("s2", "Pour", 1)]})
    response = client.post(f"/notes/{note['id']}/promote", json={"block_id": "f", "kind": "flowchart"}, headers=OWNER)
    chart_id = response.json()["item_id"]
    assert [chart["is_new"] for chart in client.get("/flowcharts").json() if chart["id"] == chart_id] == [True]
    assert client.post("/seen", json={"kind": "flowchart", "id": chart_id}).status_code == 204
    assert [chart["is_new"] for chart in client.get("/flowcharts").json() if chart["id"] == chart_id] == [False]
    # Having opened it is not an edit: the promotion still undoes.
    assert client.post(f"/workspace/history/{response.headers['X-Workspace-Action']}/undo", headers=OWNER).status_code == 200

    created = concept(client, "Seen concept")
    assert file_of(client, created["id"])["is_new"]
    client.post("/seen", json={"kind": "concept", "id": created["id"]})
    assert not file_of(client, created["id"])["is_new"]


def test_unfiled_concepts_are_filed_once_following_chains_of_connections(client: TestClient, db_session: Session):
    if db_session.query(models.Vault).count() == 0:
        db_session.add(models.Vault(id=1, name="My vault", sort_order=0))
    crypto = models.KnowledgeEntry(name="Cryptography", entry_type="folder", parent_id=None, sort_order=0)
    db_session.add(crypto)
    db_session.flush()
    symmetric = models.Concept(name="Symmetric Encryption", concept_type="concept", description="", blocks=[])
    aes = models.Concept(name="AES", concept_type="algorithm", description="", blocks=[])
    keys = models.Concept(name="Keys", concept_type="concept", description="", blocks=[])
    plaintext = models.Concept(name="Plaintext", concept_type="definition", description="", blocks=[])
    db_session.add_all([symmetric, aes, keys, plaintext])
    db_session.flush()
    db_session.add(models.KnowledgeEntry(name="Symmetric Encryption", entry_type="concept", concept_id=symmetric.id, parent_id=crypto.id, sort_order=0))
    # AES only reaches Cryptography through Keys, which isn't filed yet either.
    db_session.add_all([
        models.Relationship(source_concept_id=aes.id, target_concept_id=keys.id, relationship_type="USES"),
        models.Relationship(source_concept_id=symmetric.id, target_concept_id=keys.id, relationship_type="USES"),
    ])
    db_session.commit()

    assert file_unfiled_concepts(db_session) is True
    parents = {entry.concept_id: entry.parent_id for entry in db_session.query(models.KnowledgeEntry).filter_by(entry_type="concept")}
    inbox = db_session.query(models.KnowledgeEntry).filter_by(name="Inbox", entry_type="folder").one()
    assert parents == {symmetric.id: crypto.id, keys.id: crypto.id, aes.id: crypto.id, plaintext.id: inbox.id}
    assert file_unfiled_concepts(db_session) is False


def test_todays_note_comes_back_from_trash(client: TestClient):
    note = client.post("/journal/today", json={"date": "2026-11-04"}, headers=OWNER).json()
    assert client.delete(f"/notes/{note['id']}", headers=OWNER).status_code in (200, 204)
    again = client.post("/journal/today", json={"date": "2026-11-04"}, headers=OWNER).json()
    assert again["id"] == note["id"]


def test_search_marks_journal_notes(client: TestClient):
    client.post("/journal/today", json={"date": "2026-11-04"}, headers=OWNER)
    client.post("/notes", json={"name": "11/4 general"}, headers=OWNER)
    results = {item["title"]: item for item in client.get("/workspace/search", params={"q": "11/4"}).json()}
    assert (results["11/4/2026"]["journal"], results["11/4/2026"]["journal_date"]) == (True, "2026-11-04")
    assert (results["11/4 general"]["journal"], results["11/4 general"]["journal_date"]) == (True, None)


def test_a_concept_goes_to_the_folder_named_in_its_line(client: TestClient):
    graphs = folder(client, "Graph Algorithms")
    folder(client, "Algorithms")
    note = client.post("/journal/today", json={"date": "2026-11-04"}, headers=OWNER).json()
    lines = [b("a", "Hello", 0, "send"), b("a1", "First line", 1), b("p", "Heap", 0, "add"), b("p1", "Sift down", 1)]
    client.patch(f"/notes/{note['id']}", json={"blocks": lines})
    assert client.get("/journal").json()[0]["send_count"] == 2  # ◇ and + lines both wait to be sent

    by_name = client.post(f"/notes/{note['id']}/promote", json={"block_id": "a", "kind": "concept", "name": "Hello", "folder_name": "graph algorithms"}, headers=OWNER).json()
    assert by_name["folder_id"] == graphs["id"]  # matched by name, ignoring case
    client.patch(f"/notes/{note['id']}", json={"blocks": [b("x", "Fresh", 0, "send")]})
    made = client.post(f"/notes/{note['id']}/promote", json={"block_id": "x", "kind": "concept", "name": "Fresh", "folder_name": "Physics"}, headers=OWNER).json()
    assert names(client)[made["folder_id"]] == "Physics"  # a new folder, at the top level
    assert [entry["parent_id"] for entry in client.get("/knowledge").json() if entry["name"] == "Physics"] == [None]
