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
from .recall_service import grade_answer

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

# name: (folder, what it is in the student's words, [(their name for the link, target)], weeks back it was first written down)
CONCEPTS: dict[str, tuple[str, str, list[tuple[str, str]], int]] = {
    # Spring: linear algebra and security
    "Matrix Rank": ("Linear Algebra", "The number of linearly independent columns: $\\operatorname{rank}(A) = \\dim \\operatorname{col}(A)$", [], 42),
    "Null Space": ("Linear Algebra", "All $\\mathbf{x}$ with $A\\mathbf{x} = \\mathbf{0}$; its dimension is $n - \\operatorname{rank}(A)$", [("related to", "Matrix Rank")], 41),
    "Determinant": ("Linear Algebra", "Scales volume; $\\det(A) = 0$ exactly when $A$ is not invertible", [("related to", "Matrix Rank")], 39),
    "Eigenvalue": ("Linear Algebra", "A scalar $\\lambda$ with $A\\mathbf{v} = \\lambda\\mathbf{v}$ for some $\\mathbf{v} \\neq \\mathbf{0}$; roots of $\\det(A - \\lambda I) = 0$", [("requires", "Determinant")], 37),
    "Eigenvector": ("Linear Algebra", "A nonzero $\\mathbf{v}$ that $A$ only stretches: $A\\mathbf{v} = \\lambda\\mathbf{v}$", [("part of", "Eigenvalue"), ("contained in", "Null Space")], 37),
    "Diagonalization": ("Linear Algebra", "$A = PDP^{-1}$ when $A$ has $n$ independent eigenvectors", [("requires", "Eigenvector")], 35),
    "Orthogonal Projection": ("Linear Algebra", "$\\operatorname{proj}_{\\mathbf{u}}\\mathbf{v} = \\frac{\\mathbf{v}\\cdot\\mathbf{u}}{\\mathbf{u}\\cdot\\mathbf{u}}\\,\\mathbf{u}$", [], 33),
    "Gram-Schmidt Process": ("Linear Algebra", "Turns a basis into an orthonormal one by subtracting projections", [("uses", "Orthogonal Projection")], 32),
    "Threat Model": ("Security", "Who might attack, what they want, and what they can do", [], 40),
    "SQL Injection": ("Security", "Untrusted input changes the meaning of a query", [("example of", "Threat Model")], 38),
    "Cross-Site Scripting": ("Security", "Injected script runs in another user's browser", [("example of", "Threat Model"), ("contrasts with", "SQL Injection")], 36),
    "Hash Function": ("Cryptography", "Maps any input to a fixed-size digest; hard to invert or collide", [], 34),
    "Digital Signature": ("Cryptography", "Proves who sent a message and that it wasn't changed", [("uses", "Hash Function")], 31),
    "Diffie-Hellman": ("Cryptography", "Two parties agree on a secret over a public channel: $g^{ab} \\bmod p$", [], 30),
    "RSA": ("Cryptography", "Public-key encryption from $c = m^e \\bmod n$; security rests on factoring $n = pq$", [("used by", "Digital Signature")], 29),
    "AES": ("Cryptography", "The standard symmetric block cipher; 128-bit blocks", [("contrasts with", "RSA")], 28),
    "Public Key Infrastructure": ("Cryptography", "Certificates and authorities that tie public keys to identities", [("uses", "Digital Signature")], 27),
    # Fall: algorithms
    "Breadth-First Search": ("Graphs", "Explores a graph level by level with a queue; shortest paths when every edge costs 1", [], 13),
    "Depth-First Search": ("Graphs", "Explores as deep as possible before backtracking", [("contrasts with", "Breadth-First Search")], 13),
    "Topological Sort": ("Graphs", "Orders a DAG so every edge points forward; Kahn's algorithm or DFS finish times", [("uses", "Depth-First Search")], 12),
    "Priority Queue": ("Graphs", "Always hands back the smallest key; a binary heap does it in $O(\\log n)$", [], 11),
    "Dijkstra's Algorithm": ("Graphs", "Shortest paths from one source when no edge is negative; $O((V + E)\\log V)$ with a heap", [("uses", "Priority Queue"), ("generalizes", "Breadth-First Search")], 11),
    "Bellman-Ford": ("Graphs", "Shortest paths even with negative edges: relax every edge $V - 1$ times", [("contrasts with", "Dijkstra's Algorithm")], 10),
    "Union-Find": ("Graphs", "Tracks connected groups; near-constant time with path compression", [], 9),
    "Minimum Spanning Tree": ("Graphs", "The cheapest set of edges that connects every vertex", [], 9),
    "Kruskal's Algorithm": ("Graphs", "Builds an MST by adding the cheapest edge that doesn't make a cycle", [("uses", "Union-Find"), ("part of", "Minimum Spanning Tree")], 9),
    "Prim's Algorithm": ("Graphs", "Grows an MST from one vertex, always taking the cheapest edge out", [("uses", "Priority Queue"), ("contrasts with", "Kruskal's Algorithm")], 8),
    "Memoization": ("Dynamic Programming", "Cache each subproblem's answer so it is computed once", [], 7),
    "Longest Common Subsequence": ("Dynamic Programming", "$L[i][j] = L[i-1][j-1] + 1$ on a match, else $\\max(L[i-1][j], L[i][j-1])$", [("uses", "Memoization")], 6),
    "Knapsack Problem": ("Dynamic Programming", "Best value within a weight limit; $O(nW)$ table", [("uses", "Memoization")], 5),
    "Edit Distance": ("Dynamic Programming", "Fewest inserts, deletes and swaps to turn one string into another", [("similar to", "Longest Common Subsequence")], 4),
    # Personal
    "Spaced Repetition": ("Reading", "Review just before you'd forget; intervals grow each time", [], 20),
    "Retrieval Practice": ("Reading", "Pulling an answer out of memory beats re-reading it", [("related to", "Spaced Repetition")], 20),
    "Interleaving": ("Reading", "Mixing problem types forces you to pick the method", [("related to", "Retrieval Practice")], 19),
}

# What this student decided to keep track of (Settings › Attributes): every new concept starts with these. The app has
# no list of its own.
ATTRIBUTES = ["in my words", "question", "watch out"]
# What they have recall ask about (Settings › Ask about).
RECALL_ATTRIBUTES = ["in my words", "watch out", "runtime"]
# What they wrote for some of them, plus others they made up for one subject. Blank ones aren't kept.
WRITTEN: dict[str, list[tuple[str, str]]] = {
    "Matrix Rank": [("question", "How many columns actually add something new?"), ("exam", "always")],
    "Null Space": [("question", "What does $A$ send to zero?")],
    "Determinant": [("watch out", "Row swaps flip the sign"), ("exam", "always")],
    "Eigenvalue": [("question", "Which stretches keep the direction?"), ("watch out", "$\\lambda = 0$ is allowed; $\\mathbf{v} = \\mathbf{0}$ isn't"), ("exam", "always")],
    "Eigenvector": [("watch out", "Any nonzero multiple works too")],
    "Diagonalization": [("question", "Why bother? $A^k = PD^kP^{-1}$"), ("exam", "likely")],
    "Orthogonal Projection": [("question", "What is the closest point on the line?")],
    "Gram-Schmidt Process": [("watch out", "Normalize at the end, not every step"), ("exam", "likely")],
    "SQL Injection": [("how to stop it", "Parameterized queries"), ("seen in", "Lab 2, the toy login form")],
    "Cross-Site Scripting": [("how to stop it", "Escape on output; set a content security policy"), ("seen in", "Lab 3")],
    "Hash Function": [("question", "How do you check a file without comparing all of it?"), ("watch out", "MD5 and SHA-1 are broken")],
    "Digital Signature": [("question", "Who really sent this?")],
    "Diffie-Hellman": [("question", "How do two strangers agree on a secret in public?"), ("watch out", "Doesn't prove who you're talking to")],
    "RSA": [("watch out", "Slow: only used to exchange a key"), ("seen in", "TLS certificates")],
    "AES": [("seen in", "Disk encryption, TLS")],
    "Breadth-First Search": [("question", "What's the fewest steps from here?"), ("runtime", "$O(V + E)$"), ("exam", "always")],
    "Depth-First Search": [("runtime", "$O(V + E)$"), ("exam", "always")],
    "Topological Sort": [("question", "What order can I take the courses in?"), ("runtime", "$O(V + E)$"), ("watch out", "Only works without cycles")],
    "Priority Queue": [("question", "What should I deal with next?")],
    "Dijkstra's Algorithm": [("question", "What's the shortest way there?"), ("watch out", "One negative edge breaks it"), ("runtime", "$O((V + E)\\log V)$"), ("exam", "always")],
    "Bellman-Ford": [("question", "And if some edges are negative?"), ("runtime", "$O(VE)$"), ("exam", "likely")],
    "Union-Find": [("question", "Are these two already connected?"), ("runtime", "about $O(1)$ each")],
    "Kruskal's Algorithm": [("runtime", "$O(E \\log E)$"), ("exam", "likely")],
    "Prim's Algorithm": [("runtime", "$O(E \\log V)$"), ("exam", "likely")],
    "Memoization": [("watch out", "Needs subproblems that repeat")],
    "Knapsack Problem": [("question", "What's worth packing?"), ("watch out", "$O(nW)$ isn't polynomial in the input size"), ("exam", "likely")],
    "Edit Distance": [("seen in", "Spell checkers, git diff")],
    "Spaced Repetition": [("how I use it", "Vocab deck every morning"), ("where I read it", "Make It Stick, ch. 3")],
    "Retrieval Practice": [("how I use it", "Close the book and explain it out loud")],
    "Interleaving": [("how I use it", "Shuffle old problem sets before an exam")],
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
# What the daily notes say, dealt like cards (see _deal) so that no sentence keeps coming back. {c}: a concept.
SPRING_LINES = [
    "Lecture on [[{c}]]. Followed it until the last example.",
    "[[{c}]] finally makes sense after drawing it out.",
    "Office hours: asked about [[{c}]], cleared up my mistake.",
    "Practice exam tonight; weakest on [[{c}]].",
    "Explained [[{c}]] to Sam at lunch, got stuck halfway.",
    "Still mixing up the definition of [[{c}]].",
    "[[{c}]] came up again in the homework.",
    "Rewrote my page on [[{c}]] in simpler words.",
    "Linear algebra went fast today; rewrote the notes after.",
    "Security reading for Thursday: OWASP top ten.",
    "Lab: broke the toy login form with a quote character. Fun.",
    "Group study in the library, 2 hours.",
    "Proof that $\\det(AB) = \\det(A)\\det(B)$ finally clicked.",
    "Tired today, only did flashcards.",
    "Quiz back: 17/20, lost points on signs.",
    "Row reduction by hand, ten in a row.",
    "$A^T A$ is always symmetric, wrote out why.",
    "Missed lecture, copied notes from Priya.",
    "Homework 4 done except the last proof.",
    "Capture-the-flag night with the security club.",
    "Lab writeup took longer than the lab.",
    "Reading ahead over coffee, chapter 6.",
    "Midterm review session, brought my list of questions.",
    "Slow start, but the problem set is in.",
]
SUMMER_LINES = [
    "Tried [[{c}]] on the vocab deck; harder but it sticks.",
    "Notes on [[{c}]] from the train.",
    "Summer: reading a chapter of Make It Stick a day.",
    "Planned the fall schedule around the algorithms course.",
    "Short day. Went for a run, read for an hour.",
    "Set up the side project repo, wrote the README.",
    "Vocab deck: 40 cards, 6 missed.",
    "Rainy day, cleaned up old notes.",
    "Watched two lectures ahead for the fall.",
    "Made it through chapter 5, slower than planned.",
]
FALL_LINES = [
    "Algorithms lecture: [[{c}]]. Need to redo the example by hand.",
    "TA showed a neat trick for [[{c}]].",
    "Mock interview prep: explained [[{c}]] out loud.",
    "[[{c}]] from memory: got most of it.",
    "Coded [[{c}]] from scratch, off by one twice.",
    "Why does [[{c}]] work? Wrote the argument out.",
    "Compared my version of [[{c}]] with the textbook's.",
    "Whiteboard practice on [[{c}]] with Sam.",
    "Problem set due Friday; started the graph questions.",
    "Stuck on the proof for an hour, then saw it.",
    "Recall check on the flowcharts: missed two steps.",
    "Recurrence for today: $T(n) = 2T(n/2) + n$, so $O(n \\log n)$.",
    "Group project meeting, split up the tasks.",
    "Reviewed last week's journal and sent the good bits.",
    "Library till late; finished the DP problems.",
    "Career office: resume needs one page.",
    "Problem 2 was a trick question, no loop needed.",
    "Merged the project branch, two conflicts.",
    "Exchange argument for greedy proofs, wrote a template.",
    "Phone screen went fine, ran out of time on part two.",
    "Quiz: $\\log n!$ is $\\Theta(n \\log n)$, forgot why.",
    "Slept badly, kept it to one topic.",
    "Problem set 5 back: full marks on the proofs.",
    "Drew the recursion tree for merge sort again.",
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
    """That time of that day here, as stored (UTC)."""
    return datetime.combine(day, time(hour, minute)).astimezone(timezone.utc)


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


def _deal(rng: random.Random, lines: list[str], pool: list[int]):
    """Sentences for daily notes, one at a time: a shuffled deck with each plain one once and each about a concept with
    up to eight different ones, shuffled again only when it runs out."""
    while True:
        deck = [card for line in lines for card in ([line.replace("{c}", f"c:{one}") for one in rng.sample(pool, k=min(8, len(pool)))] if "{c}" in line else [line])]
        rng.shuffle(deck)
        yield from deck


def _wipe(db: Session, vault_id: int) -> None:
    """Removes everything in the vault (including its Trash), leaving the vault itself."""
    tables = {name: model.__table__ for name, model in (
        ("entry", models.KnowledgeEntry), ("chart", models.Flowchart), ("node", models.FlowNode), ("edge", models.FlowEdge),
        ("concept", models.Concept), ("note", models.Note), ("relation", models.Relationship), ("promotion", models.Promotion),
        ("recall", models.RecallFlowchart), ("memory", models.FlowNodeMemory), ("event", models.FlowNodeMemoryEvent), ("trash", models.WorkspaceTrash),
        ("answer", models.ConceptAnswerMemory), ("review", models.ConceptAnswerReview),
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
        db.execute(delete(tables["answer"]).where(tables["answer"].c.concept_id.in_(concept_ids)))
        db.execute(delete(tables["review"]).where(tables["review"].c.concept_id.in_(concept_ids)))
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
    vault.attributes = ATTRIBUTES
    vault.recall_attributes = RECALL_ATTRIBUTES
    token = current_vault.set(vault.id)
    try:
        return _fill(db, today, rng, ids)
    finally:
        current_vault.reset(token)


def _fill(db: Session, today: date, rng: random.Random, ids: _Ids) -> dict[str, int]:
    history = random.Random(20261226)  # its own, so the rest of the demo stays as it was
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
    for order, (name, (folder, _words, _links, weeks)) in enumerate(CONCEPTS.items()):
        when = _at(weeks_ago(weeks), 21, rng.randint(0, 59))
        concept = models.Concept(name=name, description="", blocks=[], created_at=when, updated_at=when)
        db.add(concept)
        db.flush()
        concepts[name] = concept
        db.add(models.KnowledgeEntry(name=name, entry_type="concept", concept_id=concept.id, parent_id=folders[folder].id, sort_order=order,
                                     created_at=when, is_new=name in NEW_ARRIVALS))
    db.flush()
    cite = lambda name: f"[[c:{concepts[name].id}]]"  # noqa: E731
    for name, (_folder, words, links, _weeks) in CONCEPTS.items():
        # Written the way the app writes pages: a line for each attribute the student gave it, "question:: …", and one
        # that links another concept, "uses:: [[c:…]]", which connects the two.
        page = [_line(ids, f"in my words:: {words}")]
        page += [_line(ids, f"{label}:: {value}") for label, value in WRITTEN.get(name, [])]
        page += [_line(ids, f"{label}:: {cite(target)}") for label, target in links]
        apply_page(db, concepts[name], page)
        # Reviewed since it was written, each answer when it came due or a few days late. Some are harder than others, and
        # come back more often. The last few concepts haven't been asked about yet.
        weeks = CONCEPTS[name][3]
        if weeks < 3:
            continue
        for label in ["in my words", *(label for label, _value in WRITTEN.get(name, []))]:
            if label not in RECALL_ATTRIBUTES:
                continue
            missed = history.choice([0.03, 0.08]) if label == "in my words" else history.choice([0.08, 0.2, 0.35])
            memory = models.ConceptAnswerMemory(concept_id=concepts[name].id, attribute=label, last_tested_at=None, review_interval_days=1, knew_count=0, missed_count=0)
            day = weeks_ago(weeks)
            while True:
                day += timedelta(days=memory.review_interval_days + history.choice([0, 0, 0, 1, 1, 2, 4]))
                if day >= today:
                    break
                grade = history.choices(["AGAIN", "HARD", "GOOD", "EASY"], [missed, 0.08 + missed, 0.74 - missed, 0.12])[0]
                db.add(grade_answer(memory, grade, _at(day, 8, history.randint(0, 59))))
            if memory.last_tested_at is not None:
                db.add(memory)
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
    spring = [name for name, value in CONCEPTS.items() if value[3] >= 26]
    personal = ["Spaced Repetition", "Retrieval Practice", "Interleaving"]
    fall = [name for name, value in CONCEPTS.items() if value[3] <= 13]
    spring_lines, summer_lines, fall_lines = (
        _deal(rng, lines, [concepts[name].id for name in pool]) for lines, pool in ((SPRING_LINES, spring), (SUMMER_LINES, personal), (FALL_LINES, fall))
    )
    promoted_on = {}
    daily_count = 0
    for back in range(300, 0, -1):
        day = today - timedelta(days=back)
        if back > 165:
            lines, chance = spring_lines, 0.7 if day.weekday() < 5 else 0.2
        elif back > 105:
            lines, chance = summer_lines, 0.18
        else:
            lines, chance = fall_lines, 0.78 if day.weekday() < 5 else 0.3
        if back in RENAMED_DAYS or back in STAR_DAYS:
            chance = 1.0
        if rng.random() > chance:
            continue
        blocks = [_line(ids, next(lines)) for _ in range(rng.randint(1, 3))]
        if rng.random() < 0.55:
            for item in rng.sample(BULLET_LINES, k=rng.randint(1, 3)):
                blocks.append(_line(ids, item, style=None))
        # The day a concept was first written down, it was sent from here.
        for name in PROMOTED:
            if name not in promoted_on and weeks_ago(CONCEPTS[name][3]) <= day:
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
            # Lines still waiting to be sent: ◇ makes a new concept (with its attributes under it), + adds the
            # lines under it to an existing one.
            kind, head, children = {
                2: ("send", "Amortized analysis concept{Algorithms}", ["in my words:: A whole sequence of operations, averaged", "question:: Why is one slow step fine?", "seen in:: " + cite("Union-Find")]),
                5: ("send", "Strongly connected components concept{Graphs}", ["in my words:: Groups where everyone can reach everyone", "uses:: " + cite("Depth-First Search"), "Two DFS passes (Kosaraju)"]),
                8: ("add", "Knapsack Problem", ["0/1 version: each item once", "Unbounded version: reuse items"]),
            }[back]
            note.blocks = note.blocks + [_line(ids, head, style=None, kind=kind)] + [_line(ids, child, depth=1) for child in children]
    db.flush()
    general = 0
    for back, hour, minute, name in GENERAL_NOTES:
        day = today - timedelta(days=back)
        when = _at(day, hour, minute)
        title = name or f"{journal_name(day)} {clock_time(hour, minute)}"
        blocks = [_line(ids, next(fall_lines if back < 105 else spring_lines)) for _ in range(2)]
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
        ("Count each vertex's incoming edges -> Queue every vertex with none", 1),
        ("Queue empty?", 1),
        ("no -> Pop a vertex and output it -> Remove its edges; queue any that reach zero -> back to queue empty", 2),
        ("yes -> Output has every vertex?", 2),
        ("yes -> It's a valid order", 3),
        ("no -> There's a cycle", 3),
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
        ("For each item i -> For each capacity w", 1),
        ("Item fits (its weight ≤ w)?", 1),
        ("yes -> Take the better of skipping it or taking it — max(V[i−1][w], v_i + V[i−1][w − w_i]) -> More capacities?", 2),
        ("no -> Copy the value from the row above — V[i][w] = V[i−1][w] -> More capacities?", 2),
        ("More capacities?", 1),
        ("yes -> back to capacity", 2),
        ("no -> More items?", 2),
        ("yes -> back to each item", 3),
        ("no -> The answer is V[n][W]", 3),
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
