"""A demo notebook (a vault) that looks like ten months of one student's real use, to judge the app at volume and over time.

It is a separate vault ("Demo · a year of study"), so it never mixes with anyone's own notes: switch to it from the
vault menu. Dates are relative to the day it is built, so it always ends "yesterday" and stays current. Rebuilding
replaces the demo vault's contents and nothing else.

    python -m app.demo_data            # build or rebuild it (backs the database up first)

Keep it in step with the app: when a feature adds a new kind of data, add some of it here.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
import random

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from . import models
from .concept_service import apply_page
from .database import current_vault
from .promote_service import clock_time, journal_name

DEMO_VAULT = "Demo notebook · a year of study"

# --- what the student studied ------------------------------------------------------------------------------------

FOLDERS = {
    # name: parent
    "Courses": None,
    "Algorithms": "Courses",
    "Graphs": "Algorithms",
    "Dynamic Programming": "Algorithms",
    "Linear Algebra": "Courses",
    "Security": "Courses",
    "Cryptography": "Security",
    "Personal": None,
    "Reading": "Personal",
    "Career": "Personal",
    "Inbox": None,
}

# name: (folder, type, summary, [(relationship, target)], weeks back it was first written down)
CONCEPTS: dict[str, tuple[str, str, str, list[tuple[str, str]], int]] = {
    # Spring: linear algebra and security
    "Matrix Rank": ("Linear Algebra", "definition", "The number of linearly independent columns: $\\operatorname{rank}(A) = \\dim \\operatorname{col}(A)$", [], 42),
    "Null Space": ("Linear Algebra", "definition", "All $\\mathbf{x}$ with $A\\mathbf{x} = \\mathbf{0}$; its dimension is $n - \\operatorname{rank}(A)$", [("related to", "Matrix Rank")], 41),
    "Determinant": ("Linear Algebra", "property", "Scales volume; $\\det(A) = 0$ exactly when $A$ is not invertible", [("related to", "Matrix Rank")], 39),
    "Eigenvalue": ("Linear Algebra", "definition", "A scalar $\\lambda$ with $A\\mathbf{v} = \\lambda\\mathbf{v}$ for some $\\mathbf{v} \\neq \\mathbf{0}$; roots of $\\det(A - \\lambda I) = 0$", [("requires", "Determinant")], 37),
    "Eigenvector": ("Linear Algebra", "definition", "A nonzero $\\mathbf{v}$ that $A$ only stretches: $A\\mathbf{v} = \\lambda\\mathbf{v}$", [("part of", "Eigenvalue"), ("contained in", "Null Space")], 37),
    "Diagonalization": ("Linear Algebra", "mechanism", "$A = PDP^{-1}$ when $A$ has $n$ independent eigenvectors", [("requires", "Eigenvector")], 35),
    "Orthogonal Projection": ("Linear Algebra", "mechanism", "$\\operatorname{proj}_{\\mathbf{u}}\\mathbf{v} = \\frac{\\mathbf{v}\\cdot\\mathbf{u}}{\\mathbf{u}\\cdot\\mathbf{u}}\\,\\mathbf{u}$", [], 33),
    "Gram-Schmidt Process": ("Linear Algebra", "algorithm", "Turns a basis into an orthonormal one by subtracting projections", [("uses", "Orthogonal Projection")], 32),
    "Threat Model": ("Security", "concept", "Who might attack, what they want, and what they can do", [], 40),
    "SQL Injection": ("Security", "example", "Untrusted input changes the meaning of a query", [("example of", "Threat Model")], 38),
    "Cross-Site Scripting": ("Security", "example", "Injected script runs in another user's browser", [("example of", "Threat Model"), ("contrasts with", "SQL Injection")], 36),
    "Hash Function": ("Cryptography", "concept", "Maps any input to a fixed-size digest; hard to invert or collide", [], 34),
    "Digital Signature": ("Cryptography", "mechanism", "Proves who sent a message and that it wasn't changed", [("uses", "Hash Function")], 31),
    "Diffie-Hellman": ("Cryptography", "algorithm", "Two parties agree on a secret over a public channel: $g^{ab} \\bmod p$", [], 30),
    "RSA": ("Cryptography", "algorithm", "Public-key encryption from $c = m^e \\bmod n$; security rests on factoring $n = pq$", [("used by", "Digital Signature")], 29),
    "AES": ("Cryptography", "algorithm", "The standard symmetric block cipher; 128-bit blocks", [("contrasts with", "RSA")], 28),
    "Public Key Infrastructure": ("Cryptography", "concept", "Certificates and authorities that tie public keys to identities", [("uses", "Digital Signature")], 27),
    # Fall: algorithms
    "Breadth-First Search": ("Graphs", "algorithm", "Explores a graph level by level with a queue; shortest paths when every edge costs 1", [], 13),
    "Depth-First Search": ("Graphs", "algorithm", "Explores as deep as possible before backtracking", [("contrasts with", "Breadth-First Search")], 13),
    "Topological Sort": ("Graphs", "algorithm", "Orders a DAG so every edge points forward; Kahn's algorithm or DFS finish times", [("uses", "Depth-First Search")], 12),
    "Priority Queue": ("Graphs", "concept", "Always hands back the smallest key; a binary heap does it in $O(\\log n)$", [], 11),
    "Dijkstra's Algorithm": ("Graphs", "algorithm", "Shortest paths from one source when no edge is negative; $O((V + E)\\log V)$ with a heap", [("uses", "Priority Queue"), ("generalizes", "Breadth-First Search")], 11),
    "Bellman-Ford": ("Graphs", "algorithm", "Shortest paths even with negative edges: relax every edge $V - 1$ times", [("contrasts with", "Dijkstra's Algorithm")], 10),
    "Union-Find": ("Graphs", "concept", "Tracks connected groups; near-constant time with path compression", [], 9),
    "Minimum Spanning Tree": ("Graphs", "concept", "The cheapest set of edges that connects every vertex", [], 9),
    "Kruskal's Algorithm": ("Graphs", "algorithm", "Builds an MST by adding the cheapest edge that doesn't make a cycle", [("uses", "Union-Find"), ("part of", "Minimum Spanning Tree")], 9),
    "Prim's Algorithm": ("Graphs", "algorithm", "Grows an MST from one vertex, always taking the cheapest edge out", [("uses", "Priority Queue"), ("contrasts with", "Kruskal's Algorithm")], 8),
    "Memoization": ("Dynamic Programming", "mechanism", "Cache each subproblem's answer so it is computed once", [], 7),
    "Longest Common Subsequence": ("Dynamic Programming", "example", "$L[i][j] = L[i-1][j-1] + 1$ on a match, else $\\max(L[i-1][j], L[i][j-1])$", [("uses", "Memoization")], 6),
    "Knapsack Problem": ("Dynamic Programming", "example", "Best value within a weight limit; $O(nW)$ table", [("uses", "Memoization")], 5),
    "Edit Distance": ("Dynamic Programming", "example", "Fewest inserts, deletes and swaps to turn one string into another", [("similar to", "Longest Common Subsequence")], 4),
    # Personal
    "Spaced Repetition": ("Reading", "concept", "Review just before you'd forget; intervals grow each time", [], 20),
    "Retrieval Practice": ("Reading", "concept", "Pulling an answer out of memory beats re-reading it", [("related to", "Spaced Repetition")], 20),
    "Interleaving": ("Reading", "concept", "Mixing problem types forces you to pick the method", [("related to", "Retrieval Practice")], 19),
}

# Sent from a daily note into the files ("→" links in the journal, and "From your journal" on the page).
PROMOTED = ["Eigenvalue", "SQL Injection", "Diffie-Hellman", "Interleaving", "Dijkstra's Algorithm", "Bellman-Ford", "Union-Find", "Edit Distance"]
# Filed lately and not opened yet: green dots and +n on their folders.
NEW_ARRIVALS = ["Edit Distance", "Knapsack Problem"]

FLOWCHARTS: list[dict] = [
    {"name": "Dijkstra's algorithm", "folder": "Graphs", "weeks": 11, "recall": "fresh", "steps": [
        ("Start at the source", "start", "Distance 0 to the source, infinity to the rest", "Dijkstra's Algorithm"),
        ("Put the source in the priority queue", "process", "", "Priority Queue"),
        ("Queue empty?", "decision", "", None),
        ("Take the closest vertex", "process", "Its distance is now final", None),
        ("Relax each outgoing edge", "subprocess", "If going through it is shorter, update and push", None),
        ("Done: all shortest distances", "end", "", None),
    ], "edges": [(0, 1, "normal", None), (1, 2, "normal", None), (2, 5, "yes", "yes"), (2, 3, "no", "no"), (3, 4, "normal", None), (4, 2, "retry", "next")],
     "detail": {"step": 4, "name": "Relaxing an edge", "steps": [
        ("Edge u → v with weight w", "input_output", "", None),
        ("dist[u] + w < dist[v]?", "decision", "", None),
        ("Set dist[v] = dist[u] + w and remember u", "process", "", None),
        ("Push v with its new distance", "process", "", "Priority Queue"),
        ("Leave v as it is", "end", "", None),
     ], "edges": [(0, 1, "normal", None), (1, 2, "yes", "yes"), (2, 3, "normal", None), (1, 4, "no", "no")]}},
    {"name": "Topological sort (Kahn)", "folder": "Graphs", "weeks": 12, "recall": "fading", "steps": [
        ("Count incoming edges for every vertex", "start", "", None),
        ("Queue every vertex with none", "process", "", None),
        ("Pop a vertex and output it", "process", "", None),
        ("Remove its edges; queue any that reach zero", "process", "", None),
        ("Output has every vertex?", "decision", "", None),
        ("It's a valid order", "end", "", None),
        ("There's a cycle", "end", "", None),
    ], "edges": [(0, 1, "normal", None), (1, 2, "normal", None), (2, 3, "normal", None), (3, 2, "retry", "while queue not empty"), (3, 4, "normal", None), (4, 5, "yes", "yes"), (4, 6, "no", "no")]},
    {"name": "Solving a DP problem", "folder": "Dynamic Programming", "weeks": 7, "recall": None, "steps": [
        ("Define the subproblem in words", "start", "What does L[i][j] mean?", None),
        ("Write the recurrence", "process", "", None),
        ("Base cases", "process", "", None),
        ("Pick an order to fill the table", "process", "Every cell's inputs must come first", None),
        ("Read the answer off the table", "end", "", "Memoization"),
    ], "edges": [(0, 1, "normal", None), (1, 2, "normal", None), (2, 3, "normal", None), (3, 4, "normal", None)]},
    {"name": "Diagonalizing a matrix", "folder": "Linear Algebra", "weeks": 35, "recall": "faded", "steps": [
        ("Solve det(A − λI) = 0", "start", "The roots are the eigenvalues", "Eigenvalue"),
        ("For each λ, solve (A − λI)v = 0", "process", "", "Eigenvector"),
        ("n independent eigenvectors?", "decision", "", None),
        ("P = eigenvectors, D = eigenvalues", "end", "A = PDP⁻¹", "Diagonalization"),
        ("Not diagonalizable", "end", "", None),
    ], "edges": [(0, 1, "normal", None), (1, 2, "normal", None), (2, 3, "yes", "yes"), (2, 4, "no", "no")]},
    {"name": "TLS handshake", "folder": "Cryptography", "weeks": 27, "recall": None, "steps": [
        ("Client hello", "start", "Supported ciphers and a random number", None),
        ("Server hello and certificate", "process", "", "Public Key Infrastructure"),
        ("Client checks the certificate chain", "decision", "", "Digital Signature"),
        ("Key exchange", "process", "Ephemeral Diffie-Hellman", "Diffie-Hellman"),
        ("Both derive session keys", "process", "", None),
        ("Encrypted traffic", "end", "", "AES"),
        ("Abort the connection", "end", "", None),
    ], "edges": [(0, 1, "normal", None), (1, 2, "normal", None), (2, 3, "success", "valid"), (2, 6, "failure", "invalid"), (3, 4, "normal", None), (4, 5, "normal", None)]},
    {"name": "Responding to a security incident", "folder": "Security", "weeks": 36, "recall": None, "steps": [
        ("Detect", "start", "", None), ("Contain", "process", "", None), ("Eradicate", "process", "", None),
        ("Recover", "process", "", None), ("Write the lessons learned", "end", "", "Threat Model"),
    ], "edges": [(0, 1, "normal", None), (1, 2, "normal", None), (2, 3, "normal", None), (3, 4, "normal", None)]},
    {"name": "Weekly review", "folder": "Personal", "weeks": 22, "recall": None, "steps": [
        ("Clear the Inbox", "start", "", None), ("Skim the week's journal", "process", "", None),
        ("Send anything worth keeping", "process", "★ the lines that matter", None),
        ("Plan next week's study blocks", "end", "", "Spaced Repetition"),
    ], "edges": [(0, 1, "normal", None), (1, 2, "normal", None), (2, 3, "normal", None)]},
    {"name": "How to run Bellman-Ford by hand", "folder": "Graphs", "weeks": 10, "recall": None, "steps": [
        ("Set every distance to infinity, the source to 0", "start", "", None),
        ("Relax every edge", "process", "", "Bellman-Ford"),
        ("Repeat V − 1 times", "process", "", None),
        ("Any edge still relaxes? Negative cycle", "end", "", None),
    ], "edges": [(0, 1, "normal", None), (1, 2, "normal", None), (2, 3, "normal", None)]},
]

FILED_NOTES = [
    ("Lecture 14: shortest paths", "Graphs", 11, [
        "Single source, nonnegative weights → [[Dijkstra's Algorithm]]",
        "Negative edges allowed → [[Bellman-Ford]], $O(VE)$",
        "Unweighted → just [[Breadth-First Search]]",
        "Proof idea: once popped, a vertex's distance never improves",
    ]),
    ("Problem set 5 notes", "Dynamic Programming", 5, [
        "Q2 is [[Knapsack Problem]] in disguise",
        "Q3: [[Edit Distance]] table is $(m+1) \\times (n+1)$",
        "Q4: watch the base case when the string is empty",
    ]),
    ("Exam 2 review", "Linear Algebra", 31, [
        "Rank–nullity: $\\operatorname{rank}(A) + \\dim N(A) = n$",
        "[[Eigenvalue]] problems: always check $\\det(A - \\lambda I)$ first",
        "[[Gram-Schmidt Process]]: normalize at the end, not every step",
        "Know when a matrix is not diagonalizable",
    ]),
    ("Make It Stick (book notes)", "Reading", 20, [
        "[[Retrieval Practice]] beats re-reading",
        "Spacing feels slower but lasts longer → [[Spaced Repetition]]",
        "[[Interleaving]] makes practice harder and learning better",
    ]),
    ("Internship applications", "Career", 15, [
        "Resume: lead with the graph-search project",
        "Mock interview Thursday with the career center",
        "Practice: two medium graph problems a day",
    ]),
]

# What the journal says, by stretch of the year. {c} is replaced by a concept cited that day.
SPRING_LINES = [
    "Linear algebra lecture went fast today; rewrote the notes after.",
    "Finally see why [[{c}]] matters: it showed up in three problems.",
    "Office hours: asked about [[{c}]], cleared up the sign error.",
    "Security reading for Thursday: OWASP top ten.",
    "Lab: broke the toy login form with a quote character. Fun.",
    "Practice exam tonight; weakest on [[{c}]].",
    "Group study in the library, 2 hours.",
    "Proof that $\\det(AB) = \\det(A)\\det(B)$ finally clicked.",
    "Started the crypto unit; [[{c}]] is cleverer than it looks.",
    "Tired today, only did flashcards.",
]
SUMMER_LINES = [
    "Summer: reading a chapter of Make It Stick a day.",
    "Tried [[{c}]] on the vocab deck; harder but it sticks.",
    "Planned the fall schedule around the algorithms course.",
    "Short day. Went for a run, read for an hour.",
]
FALL_LINES = [
    "Algorithms lecture: [[{c}]]. Need to redo the example by hand.",
    "Problem set due Friday; started the graph questions.",
    "TA showed a neat trick for [[{c}]].",
    "Stuck on the proof for an hour, then saw it.",
    "Mock interview prep: explained [[{c}]] out loud.",
    "Recall check on the flowcharts: missed two steps.",
    "Recurrence for today: $T(n) = 2T(n/2) + n$, so $O(n \\log n)$.",
    "Group project meeting, split up the tasks.",
    "Reviewed last week's journal and sent the good bits.",
    "Library till late; finished the DP problems.",
]
BULLET_LINES = [
    "redo problem 3", "ask about the base case", "read section 4.2", "email the TA", "flashcards: 20 min",
    "start the lab writeup", "review last lecture", "practice two problems",
]
RENAMED_DAYS = {  # days back: a name of the student's own for that day's note
    248: "Exam 1 cram", 205: "Spring break, day 1", 160: "Last day of classes", 63: "Career fair",
    37: "Midterm", 9: "Project demo",
}
STAR_DAYS = (2, 5, 8)  # days back with a ◇ or + line still waiting to be sent
# Notes written per subject, the way the app is meant to be used: each one about one topic. Named by date and time.
SUBJECT_NOTES = [  # days back, hour, minute, lines
    (61, 10, 5, ["Shortest paths, three cases:", "- nonnegative weights → [[Dijkstra's Algorithm]] with a [[Priority Queue]]",
                 "- negative edges → [[Bellman-Ford]]", "- every edge costs 1 → [[Breadth-First Search]]"]),
    (54, 14, 30, ["MSTs: [[Kruskal's Algorithm]] sorts edges and needs [[Union-Find]] to skip cycles.",
                  "[[Prim's Algorithm]] grows one tree instead; both give a [[Minimum Spanning Tree]]."]),
    (40, 19, 12, ["DP pattern: write the recurrence, then [[Memoization]] or a table.",
                  "[[Longest Common Subsequence]] and [[Edit Distance]] fill the same kind of 2D table.",
                  "[[Knapsack Problem]]: rows are items, columns are capacities."]),
    (27, 11, 48, ["DFS order matters: [[Topological Sort]] is just [[Depth-First Search]] finish times reversed."]),
    (180, 16, 2, ["Crypto review: [[AES]] is symmetric, [[RSA]] is public key.",
                  "[[Digital Signature]] = hash then sign, so it needs a [[Hash Function]].",
                  "[[Public Key Infrastructure]] is what makes the public key trustworthy."]),
    (215, 9, 25, ["[[Eigenvalue]] first, then each [[Eigenvector]] from the null space.",
                  "[[Diagonalization]] only works with $n$ independent eigenvectors."]),
    (140, 21, 40, ["Make It Stick, again: [[Retrieval Practice]] plus [[Spaced Repetition]] for the vocab deck.",
                   "Mix problem types ([[Interleaving]]) on the next practice set."]),
    # Two subjects at once.
    (19, 22, 10, ["Interview prep: explain [[Dijkstra's Algorithm]] and why [[RSA]] is slow."]),
]
GENERAL_NOTES = [  # days back, hour, minute, name (None: named by date and time)
    (270, 21, 12, None), (230, 14, 5, "Questions for office hours"), (190, 9, 40, None), (120, 22, 15, "Ideas for a side project"),
    (88, 19, 30, None), (52, 13, 2, None), (30, 20, 45, "Things to ask in the interview"), (12, 8, 55, None), (3, 16, 20, None),
]


# --- building it ---------------------------------------------------------------------------------------------------

def _at(day: date, hour: int = 20, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=timezone.utc)


class _Ids:
    def __init__(self) -> None:
        self.count = 0

    def __call__(self) -> str:
        self.count += 1
        return f"demo{self.count:05d}"


def _line(ids: _Ids, text: str, depth: int = 0, style: str | None = "text", kind: str | None = None) -> dict:
    block = {"id": ids(), "text": text, "depth": depth, "collapsed": False}
    if style:
        block["style"] = style
    if kind:
        block["kind"] = kind
    return block


def _wipe(db: Session, vault_id: int) -> None:
    """Removes everything in the vault (including its Trash), leaving the vault itself."""
    tables = {name: model.__table__ for name, model in (
        ("entry", models.KnowledgeEntry), ("chart", models.Flowchart), ("node", models.FlowNode), ("edge", models.FlowEdge),
        ("concept", models.Concept), ("note", models.Note), ("relation", models.Relationship), ("promotion", models.Promotion),
        ("recall", models.RecallFlowchart), ("memory", models.FlowNodeMemory), ("event", models.FlowNodeMemoryEvent), ("trash", models.WorkspaceTrash),
    )}
    chart_ids = [row[0] for row in db.execute(select(tables["chart"].c.id).where(tables["chart"].c.vault_id == vault_id))]
    concept_ids = [row[0] for row in db.execute(select(tables["concept"].c.id).where(tables["concept"].c.vault_id == vault_id))]
    node_ids = [row[0] for row in db.execute(select(tables["node"].c.id).where(tables["node"].c.flowchart_id.in_(chart_ids)))] if chart_ids else []
    batch_ids = set()
    for name in ("entry", "chart", "concept", "note"):
        table = tables[name]
        batch_ids.update(row[0] for row in db.execute(select(table.c.trash_batch_id).where(table.c.vault_id == vault_id, table.c.trash_batch_id.isnot(None))))
    if node_ids:
        db.execute(delete(tables["event"]).where(tables["event"].c.node_id.in_(node_ids)))
        db.execute(delete(tables["memory"]).where(tables["memory"].c.node_id.in_(node_ids)))
    if chart_ids:
        db.execute(delete(tables["recall"]).where(tables["recall"].c.flowchart_id.in_(chart_ids)))
        db.execute(delete(tables["edge"]).where(tables["edge"].c.flowchart_id.in_(chart_ids)))
        db.execute(update(tables["node"]).where(tables["node"].c.flowchart_id.in_(chart_ids)).values(child_flowchart_id=None))
        db.execute(delete(tables["node"]).where(tables["node"].c.flowchart_id.in_(chart_ids)))
    db.execute(delete(tables["promotion"]).where(tables["promotion"].c.vault_id == vault_id))
    if concept_ids:
        db.execute(delete(tables["relation"]).where(tables["relation"].c.source_concept_id.in_(concept_ids) | tables["relation"].c.target_concept_id.in_(concept_ids)))
    db.execute(delete(tables["note"]).where(tables["note"].c.vault_id == vault_id))
    db.execute(delete(tables["chart"]).where(tables["chart"].c.vault_id == vault_id))
    db.execute(update(tables["entry"]).where(tables["entry"].c.vault_id == vault_id).values(parent_id=None))
    db.execute(delete(tables["entry"]).where(tables["entry"].c.vault_id == vault_id))
    db.execute(delete(tables["concept"]).where(tables["concept"].c.vault_id == vault_id))
    if batch_ids:
        db.execute(delete(tables["trash"]).where(tables["trash"].c.id.in_(batch_ids)))
    db.flush()


def build_demo(db: Session, today: date | None = None) -> dict[str, int]:
    """Builds (or rebuilds) the demo vault and returns how much is in it."""
    today = today or date.today()
    rng = random.Random(20260104)
    ids = _Ids()
    vault = db.query(models.Vault).filter(models.Vault.name == DEMO_VAULT).first()
    if vault is None:
        order = max((row.sort_order for row in db.query(models.Vault)), default=-1) + 1
        vault = models.Vault(name=DEMO_VAULT, sort_order=order, created_at=_at(today - timedelta(days=301), 9))
        db.add(vault)
        db.flush()
    else:
        _wipe(db, vault.id)
    token = current_vault.set(vault.id)
    try:
        return _fill(db, today, rng, ids)
    finally:
        current_vault.reset(token)


def _fill(db: Session, today: date, rng: random.Random, ids: _Ids) -> dict[str, int]:
    weeks_ago = lambda weeks: today - timedelta(weeks=weeks)  # noqa: E731
    # Folders, oldest first.
    folders: dict[str, models.KnowledgeEntry] = {}
    for order, (name, parent) in enumerate(FOLDERS.items()):
        made = today - timedelta(days=300 - order * 9) if name != "Inbox" else today - timedelta(days=40)
        folders[name] = models.KnowledgeEntry(name=name, entry_type="folder", parent_id=folders[parent].id if parent else None, sort_order=order, created_at=_at(made, 10))
        db.add(folders[name])
        db.flush()

    # Concepts and their files; pages (and so relationships) once every concept exists.
    concepts: dict[str, models.Concept] = {}
    for order, (name, (folder, kind, _summary, _relations, weeks)) in enumerate(CONCEPTS.items()):
        when = _at(weeks_ago(weeks), 21, rng.randint(0, 59))
        concept = models.Concept(name=name, concept_type=kind, description="", blocks=[], created_at=when, updated_at=when)
        db.add(concept)
        db.flush()
        concepts[name] = concept
        db.add(models.KnowledgeEntry(name=name, entry_type="concept", concept_id=concept.id, parent_id=folders[folder].id, sort_order=order,
                                     created_at=when, is_new=name in NEW_ARRIVALS))
    db.flush()
    cite = lambda name: f"[[c:{concepts[name].id}]]"  # noqa: E731
    for name, (_folder, kind, summary, relations, _weeks) in CONCEPTS.items():
        # Written the way the app writes pages: plain lines, "/uses [[…]]" relationships, and a "/algorithm" line for
        # anything that isn't just a concept (stored as "uses:: [[c:…]]" and "type:: algorithm").
        page = [_line(ids, summary)]
        page += [_line(ids, f"{relation}:: {cite(target)}") for relation, target in relations]
        if kind != "concept":
            page.append(_line(ids, f"type:: {kind}"))
        apply_page(db, concepts[name], page)
    db.flush()

    # Flowcharts, with a detailed flowchart opened from one step, and recall history on some.
    charts: dict[str, models.Flowchart] = {}

    def chart(spec: dict, folder_id: int | None, when: datetime) -> models.Flowchart:
        made = models.Flowchart(name=spec["name"], description="", folder_id=folder_id, sort_order=len(charts), created_at=when, updated_at=when)
        db.add(made)
        db.flush()
        nodes = []
        for label, node_type, description, concept in spec["steps"]:
            node = models.FlowNode(flowchart_id=made.id, label=label, node_type=node_type, description=description,
                                   concept_id=concepts[concept].id if concept else None, created_at=when, updated_at=when)
            db.add(node)
            nodes.append(node)
        db.flush()
        for source, target, edge_type, label in spec["edges"]:
            db.add(models.FlowEdge(flowchart_id=made.id, source_node_id=nodes[source].id, target_node_id=nodes[target].id, edge_type=edge_type, label=label, created_at=when, updated_at=when))
        db.flush()
        made.demo_nodes = nodes  # type: ignore[attr-defined]
        return made

    for spec in FLOWCHARTS:
        when = _at(weeks_ago(spec["weeks"]), 19, rng.randint(0, 59))
        made = chart(spec, folders[spec["folder"]].id, when)
        charts[spec["name"]] = made
        if "detail" in spec:
            detail = chart({**spec["detail"], "edges": spec["detail"]["edges"]}, None, when)
            made.demo_nodes[spec["detail"]["step"]].child_flowchart_id = detail.id  # type: ignore[attr-defined]
            detail.folder_id = folders[spec["folder"]].id
            charts[spec["detail"]["name"]] = detail
        if spec.get("recall"):
            last_seen = {"fresh": 1, "fading": 9, "faded": 40}[spec["recall"]]
            db.add(models.RecallFlowchart(flowchart_id=made.id, added_at=when))
            for node in made.demo_nodes:  # type: ignore[attr-defined]
                seen = datetime.now(timezone.utc) - timedelta(days=last_seen + rng.randint(0, 3))
                knew = rng.randint(1, 5)
                db.add(models.FlowNodeMemory(node_id=node.id, last_viewed_at=seen, last_tested_at=seen, review_interval_days=3 + knew, knew_count=knew, missed_count=rng.randint(0, 2)))
                db.add(models.FlowNodeMemoryEvent(node_id=node.id, flowchart_id=made.id, kind="viewed", occurred_at=seen))
    charts["Solving a DP problem"].is_new = True
    db.flush()

    # Longer notes written in the Journal: lecture notes, problem sets, reading.
    for order, (name, _folder, weeks, lines) in enumerate(FILED_NOTES):
        text = [line.replace("[[", "{{").replace("]]", "}}") for line in lines]
        blocks = []
        for line in text:
            for concept in CONCEPTS:
                line = line.replace("{{" + concept + "}}", cite(concept))
            blocks.append({"id": ids(), "text": line, "depth": 0, "collapsed": False})
        when = _at(weeks_ago(weeks), 15, rng.randint(0, 59))
        db.add(models.Note(name=name, folder_id=None, sort_order=100 + order, blocks=blocks, created_at=when, updated_at=when))
    db.flush()

    # The journal: daily notes most weekdays in term, a few in summer, plus general notes.
    spring = [name for name, value in CONCEPTS.items() if value[4] >= 26]
    personal = ["Spaced Repetition", "Retrieval Practice", "Interleaving"]
    fall = [name for name, value in CONCEPTS.items() if value[4] <= 13]
    promoted_on = {}
    daily_count = 0
    for back in range(300, 0, -1):
        day = today - timedelta(days=back)
        if back > 165:
            pool, lines, chance = spring, SPRING_LINES, 0.7 if day.weekday() < 5 else 0.2
        elif back > 105:
            pool, lines, chance = personal, SUMMER_LINES, 0.18
        else:
            pool, lines, chance = fall, FALL_LINES, 0.78 if day.weekday() < 5 else 0.3
        if back in RENAMED_DAYS or back in STAR_DAYS:
            chance = 1.0
        if rng.random() > chance:
            continue
        blocks = []
        for line in rng.sample(lines, k=min(len(lines), rng.randint(1, 3))):
            blocks.append(_line(ids, line.replace("{c}", f"c:{concepts[rng.choice(pool)].id}") if "{c}" in line else line))
        if rng.random() < 0.55:
            for item in rng.sample(BULLET_LINES, k=rng.randint(1, 3)):
                blocks.append(_line(ids, item, style=None))
        # The day a concept was first written down, it was sent from here.
        for name in PROMOTED:
            if name not in promoted_on and weeks_ago(CONCEPTS[name][4]) <= day:
                link = _line(ids, f"→ {cite(name)}", style=None)
                blocks.append(link)
                promoted_on[name] = (day, link["id"])
        hour, minute = rng.randint(7, 22), rng.randint(0, 59)
        # Named like the app names a new note: the date and the time it was started (unless renamed that day).
        preset = f"{journal_name(day)} {clock_time(hour, minute)}"
        note = models.Note(name=RENAMED_DAYS.get(back, preset), folder_id=None, sort_order=0, blocks=blocks, journal_date=day,
                           created_at=_at(day, hour, minute), updated_at=_at(day, min(hour + 1, 23), rng.randint(0, 59)))
        db.add(note)
        db.flush()
        daily_count += 1
        for name, value in list(promoted_on.items()):
            if value and value[0] == day:
                db.add(models.Promotion(kind="concept", item_id=concepts[name].id, source_note_id=note.id, source_block_id=value[1], created_at=_at(day, hour)))
        if back in STAR_DAYS:
            # Lines still waiting to be sent: ◇ makes a new concept (in the folder written in concept{…}), + adds the
            # lines under it to an existing one.
            kind, head, children = {
                2: ("send", "Amortized analysis concept{Algorithms}", ["A whole sequence of operations, averaged", "uses:: " + cite("Union-Find")]),
                5: ("send", "Strongly connected components concept{Graphs}", ["Two DFS passes (Kosaraju)", "uses:: " + cite("Depth-First Search"), "type:: algorithm"]),
                8: ("add", "Knapsack Problem", ["0/1 version: each item once", "Unbounded version: reuse items"]),
            }[back]
            note.blocks = note.blocks + [_line(ids, head, style=None, kind=kind)] + [_line(ids, child, depth=1) for child in children]
    db.flush()
    general = 0
    for back, hour, minute, name in GENERAL_NOTES:
        day = today - timedelta(days=back)
        when = _at(day, hour, minute)
        title = name or f"{journal_name(day)} {clock_time(hour, minute)}"
        blocks = [_line(ids, line) for line in rng.sample(FALL_LINES if back < 105 else SPRING_LINES, k=2)]
        for block in blocks:
            block["text"] = block["text"].replace("{c}", f"c:{concepts[rng.choice(fall if back < 105 else spring)].id}")
        blocks.append(_line(ids, rng.choice(BULLET_LINES), style=None))
        db.add(models.Note(name=title, folder_id=None, sort_order=general, blocks=blocks, created_at=when, updated_at=when))
        general += 1
    db.flush()
    for order, (back, hour, minute, lines) in enumerate(SUBJECT_NOTES):
        day = today - timedelta(days=back)
        when = _at(day, hour, minute)
        blocks = []
        for line in lines:
            for concept in CONCEPTS:
                line = line.replace("[[" + concept + "]]", cite(concept))
            bullet = line.startswith("- ")
            blocks.append(_line(ids, line[2:] if bullet else line, style=None if bullet else "text"))
        db.add(models.Note(name=f"{journal_name(day)} {clock_time(hour, minute)}", folder_id=None, sort_order=200 + order, blocks=blocks,
                           created_at=when, updated_at=when))
    db.flush()
    # A note with a flowchart written in it: built from its lines and drawn right there in the note.
    from .flowchart_text import sync_note_flowcharts

    day = today - timedelta(days=3)
    lines = [
        ("Practising [[Topological Sort]] by hand for the exam.", 0),
        ("flowchart:: Kahn's algorithm", 0),
        ("Count each vertex's incoming edges", 1),
        ("Queue every vertex with none", 1),
        ("Queue empty?", 1),
        ("no: Pop a vertex and output it", 2),
        ("yes: Output has every vertex?", 2),
        ("Pop a vertex and output it", 1),
        ("Remove its edges; queue any that reach zero", 1),
        ("(retry): Queue empty?", 2),
        ("Output has every vertex?", 1),
        ("yes: It's a valid order", 2),
        ("no: There's a cycle", 2),
        ("Same idea as [[Depth-First Search]] finish times, but no recursion.", 0),
    ]
    blocks = []
    for text, depth in lines:
        for concept in CONCEPTS:
            text = text.replace("[[" + concept + "]]", cite(concept))
        blocks.append(_line(ids, text, depth))
    kahn = models.Note(name=f"{journal_name(day)} {clock_time(16, 45)}", folder_id=None, sort_order=300, blocks=blocks,
                       created_at=_at(day, 16, 45), updated_at=_at(day, 17, 20))
    db.add(kahn)
    db.flush()
    sync_note_flowcharts(db, kahn)


    # Flowcharts live on their concept's page: the ones above are written there as /flowchart blocks (as the app does
    # once for flowcharts made before), and one is written fresh, the way a student would type it.
    from .database import current_vault
    from .flowchart_text import flowcharts_into_concepts

    flowcharts_into_concepts(db, vault_ids=[current_vault.get()])
    knapsack = concepts["Knapsack Problem"]
    table = [
        ("flowchart:: Filling the table", 0),
        ("For each item i", 1),
        ("For each capacity w", 1),
        ("Item fits (its weight ≤ w)?", 1),
        ("yes: Take the better of skipping it or taking it", 2),
        ("no: Copy the value from the row above", 2),
        ("Take the better of skipping it or taking it — max(V[i−1][w], v_i + V[i−1][w − w_i])", 1),
        ("→ More capacities?", 2),
        ("Copy the value from the row above — V[i][w] = V[i−1][w]", 1),
        ("More capacities?", 1),
        ("yes: For each capacity w", 2),
        ("no: More items?", 2),
        ("More items?", 1),
        ("yes: For each item i", 2),
        ("no: The answer is V[n][W]", 2),
    ]
    apply_page(db, knapsack, list(knapsack.blocks or []) + [_line(ids, text, depth) for text, depth in table])
    db.flush()

    # A couple of things in Trash.
    scratch = models.Note(name="scratch", folder_id=None, sort_order=99, blocks=[{"id": ids(), "text": "asdf", "depth": 0, "collapsed": False}],
                          created_at=_at(today - timedelta(days=6), 11), updated_at=_at(today - timedelta(days=6), 11))
    old_chart = models.Flowchart(name="Old exam plan", description="", folder_id=folders["Personal"].id, sort_order=50,
                                 created_at=_at(today - timedelta(days=200), 9), updated_at=_at(today - timedelta(days=200), 9))
    db.add_all([scratch, old_chart])
    db.flush()
    for kind, item in (("note", scratch), ("flowchart", old_chart)):
        batch = models.WorkspaceTrash(kind=kind, item_id=item.id, name=item.name, deleted_at=_at(today - timedelta(days=4), 12))
        db.add(batch)
        db.flush()
        item.deleted_at, item.trash_batch_id = batch.deleted_at, batch.id
    db.commit()
    return {
        "daily_notes": daily_count, "general_notes": general, "longer_notes": len(FILED_NOTES), "subject_notes": len(SUBJECT_NOTES),
        "folders": len(FOLDERS),
        "concepts": len(CONCEPTS), "flowcharts": len(charts), "relationships": db.query(models.Relationship).filter(
            models.Relationship.source_concept_id.in_([concept.id for concept in concepts.values()])).count(),
        "promotions": db.query(models.Promotion).count(), "waiting_to_send": len(STAR_DAYS), "in_trash": 2,
    }


def main() -> None:
    from .database import SessionLocal, engine, init_db
    from .migrations import backup_database

    init_db()
    backup = backup_database(engine, "demo-data")
    session = SessionLocal()
    try:
        stats = build_demo(session)
    finally:
        session.close()
    print(f"Built the demo notebook “{DEMO_VAULT}”: " + ", ".join(f"{count} {name.replace('_', ' ')}" for name, count in stats.items()))
    if backup:
        print(f"Backup first: {backup}")


if __name__ == "__main__":
    main()
