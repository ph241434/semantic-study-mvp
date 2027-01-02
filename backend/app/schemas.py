from datetime import date, datetime as _datetime, timezone
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_serializer


def _utc(value: _datetime) -> _datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


# Times are stored in UTC, and SQLite gives them back without saying so. Every time sent out names its zone: without
# it a browser reads a time as local, which puts an evening's note on the next day.
datetime = Annotated[_datetime, AfterValidator(_utc)]


CONCEPT_TYPES = {
    "concept",
    "definition",
    "mechanism",
    "property",
    "example",
    "theorem",
    "algorithm",
    "application",
}

RELATIONSHIP_TYPES = [
    "IS_A",
    "PART_OF",
    "USES",
    "REQUIRES",
    "CAUSES",
    "IMPLIES",
    "CONTRASTS_WITH",
    "EXAMPLE_OF",
    "SOLVES",
    "DERIVED_FROM",
    "IMPLEMENTED_BY",
    "PRODUCES",
    "DEPENDS_ON",
    "SUPPORTS",
]

QUESTION_TYPES = {
    "CONCEPT_RECALL",
    "RELATIONSHIP_RECALL",
    "EXPLANATION",
    "COMPARISON",
    "GRAPH_RECONSTRUCTION",
}

ReviewRating = Literal["AGAIN", "HARD", "GOOD", "EASY"]


def normalize_relationship_type(value: str) -> str:
    return value.strip().upper().replace(" ", "_").replace("-", "_")


MAX_NOTE_DEPTH = 12


INBOX_NAME = "Inbox"


class NoteBlock(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    text: str = Field(default="", max_length=10_000)
    depth: int = Field(default=0, ge=0)
    collapsed: bool = False
    # A journal line waiting to be sent into the file system: "send" (◇) makes a new concept from it, "add" (+) adds
    # the lines under it to an existing concept.
    kind: Literal["send", "add"] | None = None
    # A journal note's line can be plain text or a heading instead of a bullet.
    style: Literal["text", "heading"] | None = None
    # Left is the default; a line can be centered or put on the right.
    align: Literal["center", "right"] | None = None

    @model_serializer(mode="wrap")
    def drop_plain_kind(self, handler):
        # Ordinary bullets are stored and sent without a kind or style, exactly as before either existed.
        data = handler(self)
        if isinstance(data, dict):
            for key in ("kind", "style", "align"):
                if data.get(key) is None:
                    data.pop(key, None)
        return data


def _normalize_blocks(blocks: list[NoteBlock]) -> list[NoteBlock]:
    """An outline can only indent one level below the bullet above it; deeper values are pulled back."""
    previous = -1
    for block in blocks:
        block.depth = max(0, min(block.depth, previous + 1, MAX_NOTE_DEPTH))
        previous = block.depth
    if len({block.id for block in blocks}) != len(blocks):
        raise ValueError("Bullet ids must be unique")
    return blocks


class ConceptBase(BaseModel):
    name: str = Field(min_length=1, max_length=140)
    description: str = ""
    concept_type: str = "concept"

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return value.strip()

    @field_validator("concept_type")
    @classmethod
    def validate_concept_type(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in CONCEPT_TYPES:
            raise ValueError(f"concept_type must be one of: {', '.join(sorted(CONCEPT_TYPES))}")
        return normalized


class ConceptCreate(ConceptBase):
    pass


class ConceptUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=140)
    description: str | None = None
    concept_type: str | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else value

    @field_validator("concept_type")
    @classmethod
    def validate_concept_type(cls, value: str | None) -> str | None:
        if value is None:
            return value
        normalized = value.strip().lower()
        if normalized not in CONCEPT_TYPES:
            raise ValueError(f"concept_type must be one of: {', '.join(sorted(CONCEPT_TYPES))}")
        return normalized


class WorkspaceConceptRename(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=140)

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return value.strip() if isinstance(value, str) else value


class WorkspaceConceptRelation(BaseModel):
    type: str = Field(min_length=1, max_length=60)
    target_id: int = Field(ge=1)

    @field_validator("type")
    @classmethod
    def clean_type(cls, value: str) -> str:
        normalized = normalize_relationship_type(value)
        if not normalized:
            raise ValueError("type cannot be blank")
        return normalized


class WorkspaceConceptCreate(BaseModel):
    """A concept created by citing it: only the name is needed, everything else is optional."""

    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=140)
    concept_type: str = "concept"
    description: str = Field(default="", max_length=10_000)
    relation: WorkspaceConceptRelation | None = None
    # Concepts cited near it in the note it was cited from: they help decide which folder it is filed in.
    near: list[int] = Field(default_factory=list, max_length=200)
    # Its page as written up in the note (summary, kind, what it uses, anything else); used instead of description
    # and relation.
    blocks: list[NoteBlock] = Field(default_factory=list, max_length=2000)
    # The folder chosen for it, by name or path (a new one when there is none); without it, filed automatically.
    folder_name: str | None = Field(default=None, max_length=280)

    @field_validator("blocks")
    @classmethod
    def normalize_blocks(cls, value: list[NoteBlock]) -> list[NoteBlock]:
        return _normalize_blocks(value)

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return value.strip() if isinstance(value, str) else value

    @field_validator("concept_type")
    @classmethod
    def validate_concept_type(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in CONCEPT_TYPES:
            raise ValueError(f"concept_type must be one of: {', '.join(sorted(CONCEPT_TYPES))}")
        return normalized


class WorkspaceConceptUpdate(BaseModel):
    """PATCH body for a concept page. Fields that are present are applied."""

    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=140)
    concept_type: str | None = None
    blocks: list[NoteBlock] | None = Field(default=None, max_length=5_000)
    # The version these blocks were edited from: refused if the page has changed since. Without it, they just replace it.
    base: str | None = None

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value

    @field_validator("concept_type")
    @classmethod
    def validate_concept_type(cls, value: str | None) -> str | None:
        if value is None:
            return value
        normalized = value.strip().lower()
        if normalized not in CONCEPT_TYPES:
            raise ValueError(f"concept_type must be one of: {', '.join(sorted(CONCEPT_TYPES))}")
        return normalized

    @field_validator("blocks")
    @classmethod
    def normalize_blocks(cls, value: list[NoteBlock] | None) -> list[NoteBlock] | None:
        return _normalize_blocks(value) if value is not None else value


class WorkspaceConceptMove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    folder_id: int | None = Field(default=None, ge=1)
    entry_id: int | None = Field(default=None, ge=1)


class ConceptAttribute(BaseModel):
    label: str
    value: str


class ConceptRead(ConceptBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    mastery_score: float
    confidence: float
    created_at: datetime
    updated_at: datetime
    last_reviewed_at: datetime | None
    next_review_at: datetime | None
    review_interval_days: int
    # Which version of the page this is; sent back when saving it (see page_version).
    version: str | None = None
    # The concept's own page (see concept_service); description is derived from it. None in a list loaded without
    # pages (?pages=false): the page is fetched when the concept is opened.
    blocks: list[NoteBlock] | None = []
    # The attributes on its page ("question:: …"), also in a list loaded without pages: the app offers their names again.
    attributes: list[ConceptAttribute] = []


class RelationshipBase(BaseModel):
    source_concept_id: int
    target_concept_id: int
    relationship_type: str = Field(min_length=1, max_length=60)
    description: str = ""

    @field_validator("relationship_type")
    @classmethod
    def clean_relationship_type(cls, value: str) -> str:
        normalized = normalize_relationship_type(value)
        if not normalized:
            raise ValueError("relationship_type cannot be blank")
        return normalized


class RelationshipCreate(RelationshipBase):
    pass


class RelationshipUpdate(BaseModel):
    source_concept_id: int | None = None
    target_concept_id: int | None = None
    relationship_type: str | None = Field(default=None, min_length=1, max_length=60)
    description: str | None = None

    @field_validator("relationship_type")
    @classmethod
    def clean_relationship_type(cls, value: str | None) -> str | None:
        return normalize_relationship_type(value) if value is not None else value


class RelationshipRead(RelationshipBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    mastery_score: float
    confidence: float
    created_at: datetime
    updated_at: datetime
    last_reviewed_at: datetime | None
    next_review_at: datetime | None
    review_interval_days: int
    source_name: str | None = None
    target_name: str | None = None


class QuestionBase(BaseModel):
    question_text: str = Field(min_length=1)
    answer_text: str = Field(min_length=1)
    question_type: str = "CONCEPT_RECALL"
    difficulty: int = Field(default=2, ge=1, le=5)
    concept_id: int | None = None
    relationship_id: int | None = None

    @field_validator("question_type")
    @classmethod
    def validate_question_type(cls, value: str) -> str:
        normalized = value.strip().upper()
        if normalized not in QUESTION_TYPES:
            raise ValueError(f"question_type must be one of: {', '.join(sorted(QUESTION_TYPES))}")
        return normalized


class QuestionCreate(QuestionBase):
    pass


class QuestionRead(QuestionBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime


class ReviewAttemptCreate(BaseModel):
    question_id: int
    rating: ReviewRating
    response_time_ms: int | None = Field(default=None, ge=0)


class ReviewAttemptRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    question_id: int
    concept_id: int | None
    relationship_id: int | None
    rating: str
    response_time_ms: int | None
    reviewed_at: datetime


class ReviewResponse(BaseModel):
    attempt: ReviewAttemptRead
    concept: ConceptRead | None = None
    relationship: RelationshipRead | None = None


class KnowledgeEntryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    parent_id: int | None
    name: str
    entry_type: Literal["folder", "concept"]
    concept_id: int | None
    sort_order: int
    created_at: datetime | None = None
    is_new: bool = False


class KnowledgeEntryCreate(BaseModel):
    """POST body. Only folders are created through this endpoint; concept entries are seeded separately."""

    name: str = Field(min_length=1, max_length=140)
    parent_id: int | None = None
    entry_type: Literal["folder"] = "folder"

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return value.strip()


class KnowledgeEntryMove(BaseModel):
    """POST body for moving a folder. parent_id null moves it to the top level.

    position is the index among the destination's folders (the moved folder not counted); null appends.
    """

    parent_id: int | None = None
    position: int | None = Field(default=None, ge=0)


class GraphResponse(BaseModel):
    center_id: int
    depth: int
    nodes: list[ConceptRead]
    relationships: list[RelationshipRead]


GraphViewNodeType = Literal["concept", "note"]


class GraphViewBase(BaseModel):
    name: str = Field(min_length=1, max_length=140)
    view_type: str = "personal"


class GraphViewCreate(GraphViewBase):
    root_concept_id: int
    sort_order: int = 0


class GraphViewUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=140)
    sort_order: int | None = None


class GraphViewRead(GraphViewBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    root_concept_id: int
    sort_order: int
    created_at: datetime
    updated_at: datetime


class GraphViewNodeCreate(BaseModel):
    concept_id: int | None = None
    label: str = Field(min_length=1, max_length=140)
    node_type: GraphViewNodeType = "note"
    x: float = 0.0
    y: float = 0.0


class GraphViewNodeUpdate(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=140)
    x: float | None = None
    y: float | None = None


class GraphViewNodeRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    graph_view_id: int
    concept_id: int | None
    label: str
    node_type: GraphViewNodeType
    x: float
    y: float


class GraphViewEdgeCreate(BaseModel):
    source_view_node_id: int
    target_view_node_id: int
    label: str | None = None
    relationship_type: str | None = None


class GraphViewEdgeUpdate(BaseModel):
    label: str | None = None
    relationship_type: str | None = None


class GraphViewEdgeRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    graph_view_id: int
    source_view_node_id: int
    target_view_node_id: int
    label: str | None
    relationship_type: str | None


class GraphViewDetail(GraphViewRead):
    nodes: list[GraphViewNodeRead]
    edges: list[GraphViewEdgeRead]


FlowNodeType = Literal[
    "start",
    "end",
    "process",
    "decision",
    "input_output",
    "subprocess",
    "external_system",
    "data",
]

# Process-flow vocabulary, deliberately separate from RELATIONSHIP_TYPES (USES, REQUIRES, ...). The free-text
# label (e.g. "PASS", "retry after 3s") is unrestricted; edge_type only says what kind of flow it is.
FlowEdgeType = Literal["normal", "yes", "no", "success", "failure", "retry"]


class KnowledgeEntryRename(BaseModel):
    name: str = Field(min_length=1, max_length=140)

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return value.strip() if isinstance(value, str) else value


class FlowchartBase(BaseModel):
    name: str = Field(min_length=1, max_length=140)
    description: str = ""

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return value.strip()


class FlowchartCreate(FlowchartBase):
    folder_id: int | None = None


class FlowchartUpdate(BaseModel):
    """PATCH body. Fields that are present are applied, so folder_id null detaches from a folder."""

    name: str | None = Field(default=None, min_length=1, max_length=140)
    description: str | None = None
    folder_id: int | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else value


class FlowchartMove(BaseModel):
    """POST body for moving a flowchart. folder_id null moves it out of every folder.

    position is the index among the destination's flowcharts (the moved flowchart not counted); null appends.
    """

    folder_id: int | None = None
    position: int | None = Field(default=None, ge=0)


class FlowchartRead(FlowchartBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    folder_id: int | None
    sort_order: int = 0
    node_count: int = 0
    edge_count: int = 0
    # How many nodes open this flowchart as their detailed flowchart. 0 means it is a top-level flowchart.
    used_by_count: int = 0
    # Written on this concept's page, or in this note (on the line source_block_id); reached through it.
    concept_id: int | None = None
    note_id: int | None = None
    source_block_id: str | None = None
    created_at: datetime
    updated_at: datetime
    is_new: bool = False


class FlowNodeCreate(BaseModel):
    label: str = Field(min_length=1, max_length=140)
    description: str = ""
    node_type: FlowNodeType = "process"
    concept_id: int | None = None
    child_flowchart_id: int | None = None
    x: float | None = None
    y: float | None = None

    @field_validator("label")
    @classmethod
    def clean_label(cls, value: str) -> str:
        return value.strip()


class FlowNodeUpdate(BaseModel):
    """PATCH body. Fields that are present are applied, so child_flowchart_id null detaches the child."""

    label: str | None = Field(default=None, min_length=1, max_length=140)
    description: str | None = None
    node_type: FlowNodeType | None = None
    concept_id: int | None = None
    child_flowchart_id: int | None = None
    x: float | None = None
    y: float | None = None

    @field_validator("label")
    @classmethod
    def clean_label(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else value


class FlowNodeRead(BaseModel):
    id: int
    flowchart_id: int
    concept_id: int | None
    # Copied from the linked Concept so a client can render a whole flowchart from one response.
    concept_name: str | None = None
    concept_description: str | None = None
    label: str
    description: str
    node_type: FlowNodeType
    child_flowchart_id: int | None
    child_flowchart_name: str | None = None
    child_flowchart_deleted: bool = False
    x: float | None
    y: float | None
    # Written on a concept page: the line this step is written on.
    source_block_id: str | None = None


class FlowEdgeCreate(BaseModel):
    source_node_id: int
    target_node_id: int
    edge_type: FlowEdgeType = "normal"
    label: str | None = Field(default=None, max_length=140)
    description: str | None = None


class FlowEdgeUpdate(BaseModel):
    edge_type: FlowEdgeType | None = None
    label: str | None = Field(default=None, max_length=140)
    description: str | None = None


class FlowEdgeRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    flowchart_id: int
    source_node_id: int
    target_node_id: int
    edge_type: FlowEdgeType
    label: str | None
    description: str | None


class FlowchartDetail(BaseModel):
    flowchart: FlowchartRead
    nodes: list[FlowNodeRead]
    edges: list[FlowEdgeRead]


class NoteCreate(BaseModel):
    name: str = Field(min_length=1, max_length=140)
    folder_id: int | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return value.strip()


class NoteUpdate(BaseModel):
    """PATCH body. Fields that are present are applied."""

    name: str | None = Field(default=None, min_length=1, max_length=140)
    blocks: list[NoteBlock] | None = Field(default=None, max_length=5_000)
    # The version these blocks were edited from: refused if the note has changed since. Without it, they just replace it.
    base: str | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else value

    @field_validator("blocks")
    @classmethod
    def normalize_blocks(cls, value: list[NoteBlock] | None) -> list[NoteBlock] | None:
        return _normalize_blocks(value) if value is not None else value


class NoteMove(BaseModel):
    folder_id: int | None = None
    position: int | None = Field(default=None, ge=0)


class NoteRead(BaseModel):
    """Sidebar listing: everything but the outline itself."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    folder_id: int | None
    sort_order: int
    created_at: datetime
    updated_at: datetime
    journal_date: date | None = None
    send_count: int = 0
    first_line: str = ""
    is_new: bool = False


class NoteDetail(NoteRead):
    blocks: list[NoteBlock]
    # Which version of the outline this is; sent back when saving it (see page_version).
    version: str | None = None


class JournalToday(BaseModel):
    """The browser's local date, so "today" matches the person's day rather than the server's; and the name a new
    daily note gets, with the browser's local time in it (like "11/4/2026 09:12")."""

    date: date
    name: str | None = Field(default=None, max_length=140)


PromoteKind = Literal["concept", "note", "concept_addition", "flowchart"]


class PromoteRequest(BaseModel):
    block_id: str = Field(min_length=1, max_length=40)
    kind: PromoteKind
    name: str | None = Field(default=None, max_length=140)
    folder_id: int | None = None
    concept_id: int | None = None
    # Without a folder: True files it automatically (by its connections), False puts it in the Inbox.
    auto: bool = True
    # A new concept's folder by name, as written in "concept{…}": an existing folder (by name or path), else a new
    # top-level folder with that name.
    folder_name: str | None = Field(default=None, max_length=280)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else value


class Seen(BaseModel):
    """Something was opened: it is no longer new."""

    kind: Literal["note", "flowchart", "concept"]
    id: int


class PromoteResult(BaseModel):
    note: NoteDetail
    kind: PromoteKind
    item_id: int
    item_name: str
    folder_id: int | None
    notice: str | None = None


class PromoteSuggestion(BaseModel):
    """Where a promoted branch probably belongs; inbox means no better folder was found."""

    folder_id: int | None
    folder_name: str
    inbox: bool
    # What filing a new concept automatically would do: a folder's name, "New folder “X”", or "Inbox".
    concept_place: str = INBOX_NAME


class PromotionOrigin(BaseModel):
    kind: PromoteKind
    source_note_id: int
    source_note_name: str
    source_block_id: str
    journal_date: date | None
    created_at: datetime


class NoteMention(BaseModel):
    note_id: int
    note_name: str
    block_id: str
    # The bullet's text with concept links shown by name.
    text: str
    # The lines written under it, as (depth below it, text), so the mention reads in full.
    under: list[tuple[int, str]] = []


class StepMention(BaseModel):
    node_id: int
    flowchart_id: int
    flowchart_name: str
    label: str


class ConceptPageMention(BaseModel):
    concept_id: int
    concept_name: str
    block_id: str
    text: str
    under: list[tuple[int, str]] = []


class FlowchartMention(BaseModel):
    """A flowchart written in a note or on a concept page that cites the concept: shown as its drawing and the
    /flowchart lines that build it."""

    flowchart_id: int | None
    name: str
    owner: Literal["note", "concept"]
    owner_id: int
    owner_name: str
    # The /flowchart line.
    block_id: str
    # Its lines as written ("/flowchart Name", then the steps), as (depth below the /flowchart line, text).
    lines: list[tuple[int, str]]


class ConceptMentions(BaseModel):
    concept_id: int
    notes: list[NoteMention]
    steps: list[StepMention]
    # Bullets on other concepts' pages that cite it (relationship bullets excluded).
    pages: list[ConceptPageMention] = []
    # Flowcharts written in notes or on pages that cite it, each once (instead of a line for each step that does).
    flowcharts: list[FlowchartMention] = []


class RecallViews(BaseModel):
    node_ids: list[int] = Field(max_length=500)


class RecallResult(BaseModel):
    node_id: int
    knew: bool


class FlowNodeMemoryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    node_id: int
    last_viewed_at: datetime | None
    last_tested_at: datetime | None
    review_interval_days: int
    knew_count: int
    missed_count: int


class RecallNodeState(BaseModel):
    node_id: int
    last_seen_at: datetime | None
    due: bool


class RecallPlan(BaseModel):
    flowchart_id: int
    hidden_node_ids: list[int]
    nodes: list[RecallNodeState]


class RecallConcept(BaseModel):
    id: int
    name: str


class RecallRecommendation(BaseModel):
    flowchart_id: int
    name: str
    last_seen_at: datetime
    concepts: list[RecallConcept]


class RecallReviewItem(BaseModel):
    flowchart_id: int
    name: str
    # 0 = everything freshly seen, 1 = nothing seen (or long forgotten). Ranks the review list.
    need: float
    due: bool
    due_steps: int
    seen_steps: int
    total_steps: int
    last_seen_at: datetime | None
    concepts: list[RecallConcept]


class RecallLine(BaseModel):
    depth: int
    # As stored: links are [[c:<concept id>]].
    text: str


class RecallQuestion(BaseModel):
    """What a concept's page says under one attribute, to be recalled."""

    attribute: str
    lines: list[RecallLine]
    due: bool
    last_tested_at: datetime | None
    # Days until it would be asked again, for each grade it could be given now.
    intervals: dict[ReviewRating, int]


class ConceptRecall(BaseModel):
    concept_id: int
    name: str
    questions: list[RecallQuestion]


class ConceptRecallItem(BaseModel):
    concept_id: int
    name: str
    total: int
    due: int


class ConceptRecallResult(BaseModel):
    attribute: str = Field(min_length=1, max_length=60)
    grade: ReviewRating


class RecallGrades(BaseModel):
    """How many answers were given each grade."""

    again: int = 0
    hard: int = 0
    good: int = 0
    easy: int = 0


class RecallPeriod(RecallGrades):
    """One bar of the dashboard's chart: a day, or a week when it covers months. Both days are included."""

    start: date
    end: date


class RecallAttributeReport(RecallGrades):
    attribute: str


class RecallConceptReport(RecallGrades):
    concept_id: int
    name: str
    # Of the answers recall asks about now.
    total: int
    due: int
    # The day the next one is due; None when recall asks nothing about it any more.
    next_due: date | None
    last_reviewed_at: datetime | None


class RecallDashboard(BaseModel):
    """Concept reviews over the last ``days`` days, and what is due whatever the days."""

    days: int
    due_answers: int
    due_concepts: int
    # Answers that become due over the next seven days, not counting those due already.
    due_soon: int
    reviewed_today: int
    totals: RecallGrades
    periods: list[RecallPeriod]
    attributes: list[RecallAttributeReport]
    concepts: list[RecallConceptReport]


class ReconstructionResponse(BaseModel):
    concept: ConceptRead
    question: QuestionRead
    graph: GraphResponse


class DashboardCard(BaseModel):
    id: int
    label: str
    mastery_score: float
    subtitle: str | None = None


class RecentReview(BaseModel):
    id: int
    rating: str
    reviewed_at: datetime
    question_text: str
    target_label: str


class DashboardResponse(BaseModel):
    concepts_count: int
    relationships_count: int
    questions_count: int
    reviews_today_count: int
    average_concept_mastery: float
    average_relationship_mastery: float
    due_today_count: int
    weakest_concepts: list[DashboardCard]
    weakest_relationships: list[DashboardCard]
    recently_studied: list[RecentReview]

