export type ConceptType =
  | 'concept'
  | 'definition'
  | 'mechanism'
  | 'property'
  | 'example'
  | 'theorem'
  | 'algorithm'
  | 'application';

export type Rating = 'AGAIN' | 'HARD' | 'GOOD' | 'EASY';

export type Concept = {
  id: number;
  name: string;
  description: string;
  concept_type: ConceptType;
  mastery_score: number;
  confidence: number;
  created_at: string;
  updated_at: string;
  last_reviewed_at: string | null;
  next_review_at: string | null;
  review_interval_days: number;
  /** The concept's own page; description is derived from its first bullet. */
  blocks?: NoteBlock[] | null;
  /** The attributes on its page, as stored; in the list of concepts too, which leaves the pages out. */
  attributes?: { label: string; value: string }[];
  /** Which version of the page this is; sent back when saving it. */
  version?: string | null;
};

export type Relationship = {
  id: number;
  source_concept_id: number;
  target_concept_id: number;
  relationship_type: string;
  description: string;
  mastery_score: number;
  confidence: number;
  created_at: string;
  updated_at: string;
  last_reviewed_at: string | null;
  next_review_at: string | null;
  review_interval_days: number;
  source_name: string | null;
  target_name: string | null;
};

export type Question = {
  id: number;
  question_text: string;
  answer_text: string;
  question_type:
    | 'CONCEPT_RECALL'
    | 'RELATIONSHIP_RECALL'
    | 'EXPLANATION'
    | 'COMPARISON'
    | 'GRAPH_RECONSTRUCTION';
  difficulty: number;
  concept_id: number | null;
  relationship_id: number | null;
  created_at: string;
};

export type ReviewAttempt = {
  id: number;
  question_id: number;
  concept_id: number | null;
  relationship_id: number | null;
  rating: Rating;
  response_time_ms: number | null;
  reviewed_at: string;
};

export type ReviewResponse = {
  attempt: ReviewAttempt;
  concept: Concept | null;
  relationship: Relationship | null;
};

export type GraphResponse = {
  center_id: number;
  depth: number;
  nodes: Concept[];
  relationships: Relationship[];
};

export type DashboardCard = {
  id: number;
  label: string;
  mastery_score: number;
  subtitle: string | null;
};

export type RecentReview = {
  id: number;
  rating: Rating;
  reviewed_at: string;
  question_text: string;
  target_label: string;
};

export type Dashboard = {
  concepts_count: number;
  relationships_count: number;
  questions_count: number;
  reviews_today_count: number;
  average_concept_mastery: number;
  average_relationship_mastery: number;
  due_today_count: number;
  weakest_concepts: DashboardCard[];
  weakest_relationships: DashboardCard[];
  recently_studied: RecentReview[];
};

export type ReconstructionResponse = {
  concept: Concept;
  question: Question;
  graph: GraphResponse;
};

export type KnowledgeEntryType = 'folder' | 'concept';

export type KnowledgeEntry = {
  id: number;
  parent_id: number | null;
  name: string;
  entry_type: KnowledgeEntryType;
  concept_id: number | null;
  sort_order: number;
  created_at?: string | null;
  /** Arrived without being opened yet (sent from the journal or filed automatically). */
  is_new?: boolean;
};

export type TrailEntry = { id: number; name: string };

export type FilesystemBreadcrumbSegment = { id: number | null; name: string };

export type GraphViewNodeType = 'concept' | 'note';

export type GraphView = {
  id: number;
  root_concept_id: number;
  name: string;
  view_type: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type GraphViewNode = {
  id: number;
  graph_view_id: number;
  concept_id: number | null;
  label: string;
  node_type: GraphViewNodeType;
  x: number;
  y: number;
};

export type GraphViewEdge = {
  id: number;
  graph_view_id: number;
  source_view_node_id: number;
  target_view_node_id: number;
  label: string | null;
  relationship_type: string | null;
};

export type GraphViewDetail = GraphView & {
  nodes: GraphViewNode[];
  edges: GraphViewEdge[];
};


// --- Flowcharts (process graphs). Flow edges are local to one flowchart and are NOT semantic relationships. ---

export type FlowNodeType =
  | 'start'
  | 'end'
  | 'process'
  | 'decision'
  | 'input_output'
  | 'subprocess'
  | 'external_system'
  | 'data';

export type FlowEdgeType = 'normal' | 'yes' | 'no' | 'success' | 'failure' | 'retry';

export type Flowchart = {
  id: number;
  name: string;
  description: string;
  folder_id: number | null;
  /** Position among the flowcharts that share this folder_id. */
  sort_order: number;
  node_count: number;
  edge_count: number;
  /** How many nodes open this flowchart as their detailed flowchart (0 = top-level). */
  used_by_count: number;
  /** Written on this concept's page, on the line source_block_id; reached through that concept. */
  concept_id?: number | null;
  /** Or written in this note. */
  note_id?: number | null;
  source_block_id?: string | null;
  created_at: string;
  updated_at: string;
  is_new?: boolean;
};

export type FlowNode = {
  id: number;
  flowchart_id: number;
  concept_id: number | null;
  concept_name: string | null;
  concept_description: string | null;
  label: string;
  description: string;
  node_type: FlowNodeType;
  child_flowchart_id: number | null;
  child_flowchart_name: string | null;
  child_flowchart_deleted?: boolean;
  /** Written on a concept page: the line this step is written on. */
  source_block_id?: string | null;
  /** Manual position override (top-left in flow coordinates). null = automatic layout. */
  x: number | null;
  y: number | null;
};

export type FlowEdge = {
  id: number;
  flowchart_id: number;
  source_node_id: number;
  target_node_id: number;
  edge_type: FlowEdgeType;
  label: string | null;
  description: string | null;
};

export type FlowchartDetail = {
  flowchart: Flowchart;
  nodes: FlowNode[];
  edges: FlowEdge[];
};

export type WorkspaceSearchResult = {
  kind: 'folder' | 'flowchart' | 'concept' | 'node' | 'note';
  id: number;
  title: string;
  path: { id: number; name: string }[];
  flowchart_id?: number;
  node_id?: number;
  concept_id?: number;
  note_id?: number;
  /** A note outside folders: a daily or general note of the journal. */
  journal?: boolean;
  journal_date?: string | null;
};

export type TrashItem = {
  id: number;
  kind: 'folder' | 'flowchart' | 'node' | 'edge' | 'concept' | 'concept_file' | 'note';
  name: string;
  deleted_at: string;
  counts: Record<string, number>;
};

export type FlowNodeMemory = {
  node_id: number;
  last_viewed_at: string | null;
  last_tested_at: string | null;
  review_interval_days: number;
  knew_count: number;
  missed_count: number;
};

export type RecallPlan = {
  flowchart_id: number;
  hidden_node_ids: number[];
  nodes: { node_id: number; last_seen_at: string | null; due: boolean }[];
};

export type RecallRecommendation = {
  flowchart_id: number;
  name: string;
  last_seen_at: string;
  concepts: { id: number; name: string }[];
};

export type RecallReviewItem = {
  flowchart_id: number;
  name: string;
  /** 0 = everything freshly seen, 1 = nothing seen (or long forgotten). */
  need: number;
  due: boolean;
  due_steps: number;
  seen_steps: number;
  total_steps: number;
  last_seen_at: string | null;
  concepts: { id: number; name: string }[];
};

/** What recall asks about one concept: each attribute chosen in Settings, and what its page says under it. */
export type ConceptRecallPage = {
  concept_id: number;
  name: string;
  questions: {
    attribute: string;
    lines: { depth: number; text: string }[];
    due: boolean;
    last_tested_at: string | null;
    /** Days until it would be asked again, for each grade it could be given now. */
    intervals: Record<Rating, number>;
  }[];
};

/** How many answers were given each grade. */
export type RecallGrades = { again: number; hard: number; good: number; easy: number };

/** Concept reviews over the last `days` days, and what is due whatever the days. */
export type RecallDashboard = {
  days: number;
  due_answers: number;
  due_concepts: number;
  due_soon: number;
  reviewed_today: number;
  totals: RecallGrades;
  /** A day each, or a week each over months. Both dates are included. */
  periods: (RecallGrades & { start: string; end: string })[];
  attributes: (RecallGrades & { attribute: string })[];
  /** The hardest first; ones not reviewed in these days last. */
  concepts: (RecallGrades & { concept_id: number; name: string; total: number; due: number; next_due: string | null; last_reviewed_at: string | null })[];
};

export type ConceptRecallItem = { concept_id: number; name: string; total: number; due: number };

/** One bullet of an outline note. Concept links in text are stored as [[c:<concept id>]]. */
/** One line of a note. Links in text: [[c:id]] concepts, [[n:id]] notes, [[f:id]] flowcharts.
 * kind "send" marks a special line (★) to be promoted into the file system. style: a journal note's line can be plain
 * text or a heading; without a style it is a bullet. */
export type NoteBlock = { id: string; text: string; depth: number; collapsed: boolean; kind?: 'send' | 'add'; style?: 'text' | 'heading'; align?: 'center' | 'right' };

export type Note = {
  id: number;
  name: string;
  folder_id: number | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  /** Set for a daily note: the journal day it belongs to (YYYY-MM-DD). */
  journal_date?: string | null;
  /** Special bullets still waiting to be sent. */
  send_count?: number;
  /** The first line with something on it, as stored. */
  first_line?: string;
  is_new?: boolean;
};

/** version: which version of the outline this is; sent back when saving it. */
export type NoteDetail = Note & { blocks: NoteBlock[]; version?: string | null };

export type PromoteKind = 'concept' | 'note' | 'concept_addition' | 'flowchart';
/** Without a folder, auto files it by its connections (the default); auto false means the Inbox. */
export type PromoteRequest = { block_id: string; kind: PromoteKind; name?: string; folder_id?: number | null; concept_id?: number | null; auto?: boolean; folder_name?: string };
export type PromoteResult = { note: NoteDetail; kind: PromoteKind; item_id: number; item_name: string; folder_id: number | null; notice?: string | null };
/** concept_place: what filing a new concept automatically would do (a folder, a new folder, or the Inbox). */
export type PromoteSuggestion = { folder_id: number | null; folder_name: string; inbox: boolean; concept_place?: string };
export type PromotionOrigin = { kind: PromoteKind; source_note_id: number; source_note_name: string; source_block_id: string; journal_date: string | null; created_at: string };

/** Backlinks of a concept: the note bullets that link it and the flowchart steps that use it. */
export type ConceptMentions = {
  concept_id: number;
  /** under: the lines written under the mentioning line, as [depth below it, text]. */
  notes: { note_id: number; note_name: string; block_id: string; text: string; under?: [number, string][] }[];
  steps: { node_id: number; flowchart_id: number; flowchart_name: string; label: string }[];
  /** Bullets on other concepts' pages that cite it (relationship bullets show as relationships instead). */
  pages?: { concept_id: number; concept_name: string; block_id: string; text: string; under?: [number, string][] }[];
  /** Flowcharts written in a note or on a page that cite it, each once: its drawing and the lines that build it. */
  flowcharts?: { flowchart_id: number | null; name: string; owner: 'note' | 'concept'; owner_id: number; owner_name: string; block_id: string; lines: [number, string][] }[];
};

/** A separate notebook of folders, flowcharts, notes and concepts. One is shown at a time. */
/** attributes: what every new concept in it starts with, chosen by its owner. */
export type Vault = { id: number; name: string; sort_order: number; attributes?: string[]; recall_attributes?: string[] };
