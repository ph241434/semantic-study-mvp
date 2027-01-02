from datetime import datetime, timezone
import hashlib
import json

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import relationship as orm_relationship

from .database import Base, current_vault


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class Vault(Base):
    """A separate notebook: its own folders, flowcharts, notes and concepts. One is shown at a time."""

    __tablename__ = "vaults"

    id = Column(Integer, primary_key=True)
    name = Column(String(140), nullable=False)
    sort_order = Column(Integer, nullable=False, default=0, server_default="0")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    # The names of the attributes a new concept starts with, chosen by the notebook's owner. None until they choose any.
    attributes = Column(JSON, nullable=True)
    # The names of the attributes recall asks about, chosen the same way. Nothing is asked until they choose any.
    recall_attributes = Column(JSON, nullable=True)


class VaultScoped:
    """Rows that belong to one vault. New rows join the vault of the current request (see database.current_vault);
    reads are limited to it by the session listener in database.py."""

    vault_id = Column(Integer, ForeignKey("vaults.id"), nullable=False, index=True, default=lambda: current_vault.get(), server_default="1")


class Trashable:
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    trash_batch_id = Column(Integer, ForeignKey("workspace_trash.id"), nullable=True, index=True)


class Concept(VaultScoped, Trashable, Base):
    __tablename__ = "concepts"
    # Concept names are unique within a vault (two vaults may each have a "Hashing"), among the concepts not in Trash.
    __table_args__ = (Index("ix_concepts_vault_name", "vault_id", "name", unique=True, sqlite_where=text("deleted_at IS NULL")),)

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(140), nullable=False, index=True)
    description = Column(Text, nullable=False, default="")
    concept_type = Column(String(40), nullable=False, default="concept", index=True)
    mastery_score = Column(Float, nullable=False, default=0.0)
    confidence = Column(Float, nullable=False, default=0.3)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)
    last_reviewed_at = Column(DateTime(timezone=True), nullable=True)
    next_review_at = Column(DateTime(timezone=True), nullable=True, index=True)
    review_interval_days = Column(Integer, nullable=False, default=1)
    # The concept's own page: an outline in the same format as Note.blocks. Bullets like "uses:: [[c:12]]" are its
    # outgoing relationships (kept in sync by concept_service), and description is derived from the first bullet.
    blocks = Column(JSON, nullable=False, default=list)

    @property
    def version(self) -> str:
        return page_version(self.blocks)

    @property
    def attributes(self) -> list[dict]:
        """What its page records under a name of the user's own ("question:: …"), in order."""
        from .concept_service import page_attributes

        return page_attributes(self.blocks)

    outgoing_relationships = orm_relationship(
        "Relationship",
        back_populates="source",
        cascade="all, delete-orphan",
        foreign_keys="Relationship.source_concept_id",
    )
    incoming_relationships = orm_relationship(
        "Relationship",
        back_populates="target",
        cascade="all, delete-orphan",
        foreign_keys="Relationship.target_concept_id",
    )
    questions = orm_relationship("Question", back_populates="concept")
    review_attempts = orm_relationship("ReviewAttempt", back_populates="concept")


class Relationship(Base):
    __tablename__ = "relationships"

    id = Column(Integer, primary_key=True, index=True)
    source_concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=False, index=True)
    target_concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=False, index=True)
    relationship_type = Column(String(60), nullable=False, index=True)
    description = Column(Text, nullable=False, default="")
    mastery_score = Column(Float, nullable=False, default=0.0)
    confidence = Column(Float, nullable=False, default=0.3)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)
    last_reviewed_at = Column(DateTime(timezone=True), nullable=True)
    next_review_at = Column(DateTime(timezone=True), nullable=True, index=True)
    review_interval_days = Column(Integer, nullable=False, default=1)

    source = orm_relationship(
        "Concept",
        back_populates="outgoing_relationships",
        foreign_keys=[source_concept_id],
    )
    target = orm_relationship(
        "Concept",
        back_populates="incoming_relationships",
        foreign_keys=[target_concept_id],
    )
    questions = orm_relationship("Question", back_populates="relationship")
    review_attempts = orm_relationship("ReviewAttempt", back_populates="relationship")


class KnowledgeEntry(VaultScoped, Trashable, Base):
    __tablename__ = "knowledge_entries"

    id = Column(Integer, primary_key=True, index=True)
    parent_id = Column(Integer, ForeignKey("knowledge_entries.id"), nullable=True, index=True)
    name = Column(String(140), nullable=False)
    entry_type = Column(String(20), nullable=False)
    concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=True, index=True)
    sort_order = Column(Integer, nullable=False, default=0)
    # Arrived without being opened yet (sent from the journal or filed automatically); cleared when opened.
    is_new = Column(Boolean, nullable=False, default=False, server_default="0")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)

    parent = orm_relationship("KnowledgeEntry", remote_side=[id], back_populates="children")
    children = orm_relationship("KnowledgeEntry", back_populates="parent")
    concept = orm_relationship("Concept")


class Question(Base):
    __tablename__ = "questions"

    id = Column(Integer, primary_key=True, index=True)
    question_text = Column(Text, nullable=False)
    answer_text = Column(Text, nullable=False)
    question_type = Column(String(60), nullable=False, index=True)
    difficulty = Column(Integer, nullable=False, default=2)
    concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=True, index=True)
    relationship_id = Column(Integer, ForeignKey("relationships.id"), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)

    concept = orm_relationship("Concept", back_populates="questions")
    relationship = orm_relationship("Relationship", back_populates="questions")
    review_attempts = orm_relationship("ReviewAttempt", back_populates="question")


class ReviewAttempt(Base):
    __tablename__ = "review_attempts"

    id = Column(Integer, primary_key=True, index=True)
    question_id = Column(Integer, ForeignKey("questions.id"), nullable=False, index=True)
    concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=True, index=True)
    relationship_id = Column(Integer, ForeignKey("relationships.id"), nullable=True, index=True)
    rating = Column(String(20), nullable=False)
    response_time_ms = Column(Integer, nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, index=True)

    question = orm_relationship("Question", back_populates="review_attempts")
    concept = orm_relationship("Concept", back_populates="review_attempts")
    relationship = orm_relationship("Relationship", back_populates="review_attempts")


class GraphView(Base):
    __tablename__ = "graph_views"

    id = Column(Integer, primary_key=True, index=True)
    root_concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=False, index=True)
    name = Column(String(140), nullable=False, default="Overview")
    view_type = Column(String(40), nullable=False, default="personal")
    sort_order = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    nodes = orm_relationship(
        "GraphViewNode",
        back_populates="view",
        cascade="all, delete-orphan",
        order_by="GraphViewNode.id",
    )
    edges = orm_relationship(
        "GraphViewEdge",
        back_populates="view",
        cascade="all, delete-orphan",
        order_by="GraphViewEdge.id",
    )


class GraphViewNode(Base):
    __tablename__ = "graph_view_nodes"
    __table_args__ = (UniqueConstraint("graph_view_id", "concept_id", name="uq_graph_view_node_concept"),)

    id = Column(Integer, primary_key=True, index=True)
    graph_view_id = Column(Integer, ForeignKey("graph_views.id"), nullable=False, index=True)
    concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=True, index=True)
    label = Column(String(140), nullable=False)
    node_type = Column(String(20), nullable=False, default="note")
    x = Column(Float, nullable=False, default=0.0)
    y = Column(Float, nullable=False, default=0.0)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    view = orm_relationship("GraphView", back_populates="nodes")
    concept = orm_relationship("Concept")
    outgoing_edges = orm_relationship(
        "GraphViewEdge",
        back_populates="source_node",
        cascade="all, delete-orphan",
        foreign_keys="GraphViewEdge.source_view_node_id",
    )
    incoming_edges = orm_relationship(
        "GraphViewEdge",
        back_populates="target_node",
        cascade="all, delete-orphan",
        foreign_keys="GraphViewEdge.target_view_node_id",
    )


class GraphViewEdge(Base):
    __tablename__ = "graph_view_edges"

    id = Column(Integer, primary_key=True, index=True)
    graph_view_id = Column(Integer, ForeignKey("graph_views.id"), nullable=False, index=True)
    source_view_node_id = Column(Integer, ForeignKey("graph_view_nodes.id"), nullable=False, index=True)
    target_view_node_id = Column(Integer, ForeignKey("graph_view_nodes.id"), nullable=False, index=True)
    label = Column(String(140), nullable=True)
    relationship_type = Column(String(60), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    view = orm_relationship("GraphView", back_populates="edges")
    source_node = orm_relationship(
        "GraphViewNode", back_populates="outgoing_edges", foreign_keys=[source_view_node_id]
    )
    target_node = orm_relationship(
        "GraphViewNode", back_populates="incoming_edges", foreign_keys=[target_view_node_id]
    )


class Flowchart(VaultScoped, Trashable, Base):
    """One directed process graph. Any node may open another Flowchart via FlowNode.child_flowchart_id."""

    __tablename__ = "flowcharts"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(140), nullable=False, index=True)
    description = Column(Text, nullable=False, default="")
    # Optional home in the knowledge filesystem (must be a "folder" entry). Nullable so a flowchart can stand alone.
    folder_id = Column(Integer, ForeignKey("knowledge_entries.id"), nullable=True, index=True)
    # Position among the flowcharts that share this folder_id (NULL = the unfiled/top-level group).
    sort_order = Column(Integer, nullable=False, default=0, server_default="0")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)
    # Arrived without being opened yet (sent from the journal or filed automatically); cleared when opened.
    is_new = Column(Boolean, nullable=False, default=False, server_default="0")
    # Written on a concept page: the concept, and the line it's built from (the /flowchart line, or for a detailed
    # flowchart the step it's written under). The text is the only source; see flowchart_text.
    concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=True, index=True)
    # Or written in a note (a /flowchart block in it), drawn there.
    note_id = Column(Integer, ForeignKey("notes.id"), nullable=True, index=True)
    source_block_id = Column(String(40), nullable=True)

    folder = orm_relationship("KnowledgeEntry")
    nodes = orm_relationship(
        "FlowNode",
        back_populates="flowchart",
        cascade="all, delete-orphan",
        order_by="FlowNode.id",
        foreign_keys="FlowNode.flowchart_id",
    )
    edges = orm_relationship(
        "FlowEdge",
        back_populates="flowchart",
        cascade="all, delete-orphan",
        order_by="FlowEdge.id",
    )


class FlowNode(Trashable, Base):
    """One occurrence of a step inside one Flowchart.

    concept_id points at a global, reusable Concept that the node never owns or deletes. The same Concept may
    appear in many flowcharts (or several times in one), each occurrence with its own label, description and edges.
    """

    __tablename__ = "flow_nodes"

    id = Column(Integer, primary_key=True, index=True)
    flowchart_id = Column(Integer, ForeignKey("flowcharts.id"), nullable=False, index=True)
    concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=True, index=True)
    label = Column(String(140), nullable=False)
    description = Column(Text, nullable=False, default="")
    node_type = Column(String(20), nullable=False, default="process")
    # Deliberately not unique: several nodes may open the same reusable detail flowchart.
    child_flowchart_id = Column(Integer, ForeignKey("flowcharts.id"), nullable=True, index=True)
    # The line on the concept page this step is written on (so it keeps its recall history across edits).
    source_block_id = Column(String(40), nullable=True)
    # Manual position override only. NULL means "use the automatic layout".
    x = Column(Float, nullable=True)
    y = Column(Float, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    flowchart = orm_relationship("Flowchart", back_populates="nodes", foreign_keys=[flowchart_id])
    child_flowchart = orm_relationship("Flowchart", foreign_keys=[child_flowchart_id])
    concept = orm_relationship("Concept")
    outgoing_edges = orm_relationship(
        "FlowEdge",
        back_populates="source_node",
        cascade="all, delete-orphan",
        foreign_keys="FlowEdge.source_node_id",
    )
    incoming_edges = orm_relationship(
        "FlowEdge",
        back_populates="target_node",
        cascade="all, delete-orphan",
        foreign_keys="FlowEdge.target_node_id",
    )


class FlowEdge(Trashable, Base):
    """Directed process/control-flow edge, local to ONE Flowchart. Not a semantic Relationship."""

    __tablename__ = "flow_edges"
    __table_args__ = (CheckConstraint("source_node_id != target_node_id", name="ck_flow_edge_no_self_loop"),)

    id = Column(Integer, primary_key=True, index=True)
    flowchart_id = Column(Integer, ForeignKey("flowcharts.id"), nullable=False, index=True)
    source_node_id = Column(Integer, ForeignKey("flow_nodes.id"), nullable=False, index=True)
    target_node_id = Column(Integer, ForeignKey("flow_nodes.id"), nullable=False, index=True)
    edge_type = Column(String(20), nullable=False, default="normal")
    label = Column(String(140), nullable=True)
    description = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    flowchart = orm_relationship("Flowchart", back_populates="edges")
    source_node = orm_relationship("FlowNode", back_populates="outgoing_edges", foreign_keys=[source_node_id])
    target_node = orm_relationship("FlowNode", back_populates="incoming_edges", foreign_keys=[target_node_id])


def page_version(blocks: list[dict] | None) -> str:
    """Names an outline by its content. A save sends back the version it was edited from, so one made from an outline
    that has changed since (in another tab, say) is refused instead of replacing it."""
    return hashlib.sha256(json.dumps(blocks or [], sort_keys=True).encode()).hexdigest()[:20]


class Note(VaultScoped, Trashable, Base):
    """An outline note: a sidebar file whose content is a flat list of bullets, each with an indent depth.

    blocks is [{"id": str, "text": str, "depth": int, "collapsed": bool}, ...]. Concept links inside text are stored
    as [[c:<concept id>]] so they follow concept renames.
    """

    __tablename__ = "notes"
    # One daily note per day in each vault. Notes without a date (general notes, filed notes) are not limited.
    __table_args__ = (Index("ix_notes_vault_journal_date", "vault_id", "journal_date", unique=True),)

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(140), nullable=False, index=True)
    folder_id = Column(Integer, ForeignKey("knowledge_entries.id"), nullable=True, index=True)
    sort_order = Column(Integer, nullable=False, default=0, server_default="0")
    blocks = Column(JSON, nullable=False, default=list)
    # Arrived without being opened yet (sent from the journal or filed automatically); cleared when opened.
    is_new = Column(Boolean, nullable=False, default=False, server_default="0")
    # Set for a daily note: the journal day it belongs to.
    journal_date = Column(Date, nullable=True, index=True)

    @property
    def version(self) -> str:
        return page_version(self.blocks)

    @property
    def send_count(self) -> int:
        """Special bullets still waiting to be sent into the file system."""
        return sum(1 for block in self.blocks or [] if block.get("kind") in ("send", "add"))

    @property
    def first_line(self) -> str:
        """The first line with something on it, as stored (links as [[c:id]]), for the Journal list."""
        return next((text for block in self.blocks or [] if (text := (block.get("text") or "").strip())), "")[:300]
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    folder = orm_relationship("KnowledgeEntry")


class Promotion(VaultScoped, Base):
    """Where something in the file system came from: a bullet promoted out of a journal (or any) note."""

    __tablename__ = "promotions"

    id = Column(Integer, primary_key=True)
    # concept, note, concept_addition or flowchart; item_id is the concept, note or flowchart it went to.
    kind = Column(String(20), nullable=False)
    item_id = Column(Integer, nullable=False, index=True)
    source_note_id = Column(Integer, ForeignKey("notes.id"), nullable=False, index=True)
    source_block_id = Column(String(40), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class FlowNodeMemory(Base):
    """Optional memory-recall state for one flow node: when it was last looked at or tested, and how long it lasts."""

    __tablename__ = "flow_node_memory"

    id = Column(Integer, primary_key=True)
    node_id = Column(Integer, ForeignKey("flow_nodes.id"), nullable=False, unique=True, index=True)
    last_viewed_at = Column(DateTime(timezone=True), nullable=True)
    last_tested_at = Column(DateTime(timezone=True), nullable=True)
    review_interval_days = Column(Integer, nullable=False, default=3)
    knew_count = Column(Integer, nullable=False, default=0)
    missed_count = Column(Integer, nullable=False, default=0)

    node = orm_relationship("FlowNode")


class RecallFlowchart(Base):
    """A flowchart the user explicitly put in the recall list. Nothing is reviewed until it is added here."""

    __tablename__ = "recall_flowcharts"

    id = Column(Integer, primary_key=True)
    flowchart_id = Column(Integer, ForeignKey("flowcharts.id"), nullable=False, unique=True, index=True)
    added_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class ConceptAnswerMemory(Base):
    """How well one answer on a concept's page is known: what it says under one attribute, by the attribute's name."""

    __tablename__ = "concept_answer_memory"
    __table_args__ = (UniqueConstraint("concept_id", "attribute"),)

    id = Column(Integer, primary_key=True)
    concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=False, index=True)
    # Whatever its capitals: "Runtime" and "runtime" are one attribute.
    attribute = Column(String(60), nullable=False)
    last_tested_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    review_interval_days = Column(Integer, nullable=False, default=1)
    knew_count = Column(Integer, nullable=False, default=0)
    missed_count = Column(Integer, nullable=False, default=0)


class ConceptAnswerReview(Base):
    """Append-only log of how each answer went when it was reviewed. The dashboard is counted from it; when an answer is
    asked next comes from ConceptAnswerMemory."""

    __tablename__ = "concept_answer_reviews"

    id = Column(Integer, primary_key=True)
    concept_id = Column(Integer, ForeignKey("concepts.id"), nullable=False, index=True)
    # As in ConceptAnswerMemory: the attribute's name, whatever its capitals.
    attribute = Column(String(60), nullable=False)
    # AGAIN, HARD, GOOD or EASY.
    grade = Column(String(20), nullable=False)
    # How many days it was given until it's asked again.
    interval_days = Column(Integer, nullable=False)
    reviewed_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, index=True)


class FlowNodeMemoryEvent(Base):
    """Append-only log of recall activity: a step was viewed ("view") or tested ("knew" / "missed")."""

    __tablename__ = "flow_node_memory_events"

    id = Column(Integer, primary_key=True)
    node_id = Column(Integer, ForeignKey("flow_nodes.id"), nullable=False, index=True)
    flowchart_id = Column(Integer, ForeignKey("flowcharts.id"), nullable=False, index=True)
    kind = Column(String(20), nullable=False)
    occurred_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, index=True)


class WorkspaceTrash(Base):
    __tablename__ = "workspace_trash"

    id = Column(Integer, primary_key=True)
    kind = Column(String(30), nullable=False)
    item_id = Column(Integer, nullable=False)
    name = Column(String(140), nullable=False)
    deleted_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class WorkspaceAction(Base):
    __tablename__ = "workspace_actions"

    id = Column(Integer, primary_key=True)
    session_id = Column(String(80), nullable=False, index=True)
    label = Column(String(160), nullable=False)
    before_rows = Column(JSON, nullable=False)
    after_rows = Column(JSON, nullable=False)
    expected_rows = Column(JSON, nullable=False)
    state = Column(String(20), nullable=False, default="applied")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
