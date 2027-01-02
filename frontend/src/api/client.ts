import type { Concept, ConceptMentions, ConceptRecallItem, ConceptRecallPage, ConceptType, Dashboard, Flowchart, FlowchartDetail, FlowEdge, FlowEdgeType, FlowNode, FlowNodeMemory, FlowNodeType, GraphResponse, GraphView, GraphViewDetail, GraphViewEdge, GraphViewNode, GraphViewNodeType, KnowledgeEntry, Note, NoteBlock, NoteDetail, PromoteRequest, PromoteResult, PromoteSuggestion, PromotionOrigin, Question, Rating, RecallDashboard, RecallPlan, RecallRecommendation, RecallReviewItem, ReconstructionResponse, Relationship, ReviewResponse, TrashItem, Vault, WorkspaceSearchResult } from '../types';
import { survivesClosing } from './keepalive';
import { currentVaultId } from '../workspace/vaultSetting';
import { beginWorkspaceEdit, captureHistoryContext, emitWorkspaceChange, historyStore, recordHistory, workspaceSession, type WorkspaceChanges } from '../workspace/history';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:8000').replace(/\/+$/, '');

const creationActions = new Map<number, number>();

/** Outlines being saved right now. Opening one waits for them, so it never shows the text from before a save. */
const outlineSaves = new Set<Promise<unknown>>();
function saveOutline<T>(path: string, payload: object, group?: number): Promise<T> {
  const body = JSON.stringify(payload);
  const sent = request<T>(path, { method: 'PATCH', body, keepalive: survivesClosing(body), ...(group ? { headers: { 'X-Workspace-Group': String(group) } } : {}) });
  outlineSaves.add(sent);
  const done = () => { outlineSaves.delete(sent); };
  sent.then(done, done);
  return sent;
}
async function afterSaves<T>(load: () => Promise<T>): Promise<T> {
  if (outlineSaves.size) await Promise.allSettled([...outlineSaves]);
  return load();
}

async function request<T>(path: string, options: RequestInit = {}, notify = false): Promise<T> {
  const editing = Boolean(options.method && options.method !== 'GET' && /^\/(knowledge|flowcharts|flow-nodes|flow-edges|notes|journal|workspace\/trash|workspace\/concepts)(\/|$)/.test(path));
  const finish = editing ? beginWorkspaceEdit() : undefined;
  try {
    const before = options.method && options.method !== 'GET' ? captureHistoryContext() : undefined;
    let response: Response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          'X-Workspace-Session': workspaceSession,
          'X-Vault': String(currentVaultId()),
          ...options.headers,
        },
      });
    } catch (error) {
      if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      throw new Error(`Cannot reach the local API at ${API_BASE}. Start the backend, then try again.`);
    }

    if (!response.ok) {
      const body = await response.json().catch(() => ({ detail: response.statusText }));
      // A detail can be a message or a {message, ...} object with more to act on (e.g. an existing concept's id).
      const error = new Error(typeof body.detail === 'string' ? body.detail : body.detail?.message ?? 'Request failed') as Error & { detail?: unknown; status?: number };
      error.detail = body.detail;
      error.status = response.status;
      throw error;
    }

    const actionId = Number(response.headers?.get('X-Workspace-Action'));
    const changesHeader = response.headers?.get('X-Workspace-Changes');
    const changes: WorkspaceChanges = changesHeader ? JSON.parse(changesHeader) : { entries: true, flowcharts: true, diagram_ids: [] };
    if (actionId) {
      recordHistory({ id: actionId, label: decodeURIComponent(response.headers.get('X-Workspace-Label') ?? 'Edit'), changes, before });
    }

    const result = response.status === 204 ? undefined : await response.json();
    // A notice can come in the body or, for responses that return the item itself, in a header.
    const headerNotice = response.headers?.get('X-Workspace-Notice');
    const notice = result?.notice ?? (headerNotice ? decodeURIComponent(headerNotice) : null);
    if (notify || headerNotice) emitWorkspaceChange({ changes, notice });

    return result as T;
  } finally {
    finish?.();
  }
}

export const api = {
  /** Every concept; with pages false, without each one's page (fetch it with concept(id) when it opens). */
  concepts: (options: { pages?: boolean } = {}) => request<Concept[]>(options.pages === false ? '/concepts?pages=false' : '/concepts'),
  concept: (id: number) => afterSaves(() => request<Concept>(`/concepts/${id}`)),
  createConcept: (payload: { name: string; description: string; concept_type: ConceptType }) =>
    request<Concept>('/concepts', { method: 'POST', body: JSON.stringify(payload) }),
  updateConcept: (id: number, payload: Partial<{ name: string; description: string; concept_type: ConceptType }>) =>
    request<Concept>(`/concepts/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  relationships: () => request<Relationship[]>('/relationships'),
  createRelationship: (payload: {
    source_concept_id: number;
    target_concept_id: number;
    relationship_type: string;
    description: string;
  }) => request<Relationship>('/relationships', { method: 'POST', body: JSON.stringify(payload) }),
  updateRelationship: (
    id: number,
    payload: Partial<{
      source_concept_id: number;
      target_concept_id: number;
      relationship_type: string;
      description: string;
    }>,
  ) => request<Relationship>(`/relationships/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteRelationship: (id: number) => request<void>(`/relationships/${id}`, { method: 'DELETE' }),
  graph: (conceptId: number, depth: number) => request<GraphResponse>(`/graph/${conceptId}?depth=${depth}`),
  questions: () => request<Question[]>('/questions'),
  createQuestion: (payload: {
    question_text: string;
    answer_text: string;
    question_type: Question['question_type'];
    difficulty: number;
    concept_id?: number | null;
    relationship_id?: number | null;
  }) => request<Question>('/questions', { method: 'POST', body: JSON.stringify(payload) }),
  dueQuestions: () => request<Question[]>('/study/due'),
  review: (payload: { question_id: number; rating: Rating; response_time_ms?: number }) =>
    request<ReviewResponse>('/study/review', { method: 'POST', body: JSON.stringify(payload) }),
  reconstruction: (conceptId: number, depth: number) =>
    request<ReconstructionResponse>(`/study/reconstruction/${conceptId}?depth=${depth}`),
  dashboard: () => request<Dashboard>('/dashboard'),
  search: (q: string) => request<Concept[]>(`/search?q=${encodeURIComponent(q)}`),
  knowledge: () => request<KnowledgeEntry[]>('/knowledge'),
  renameFolder: (id: number, name: string) => request<KnowledgeEntry>(`/knowledge/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }, true),
  trashFolder: (id: number) => request<void>(`/knowledge/${id}`, { method: 'DELETE' }, true),
  createKnowledgeEntry: (payload: { name: string; parent_id: number | null }) =>
    request<KnowledgeEntry>('/knowledge', { method: 'POST', body: JSON.stringify(payload) }),
  /** Moves/reorders a folder. Resolves to the destination's entries in their new order. */
  moveKnowledgeEntry: (id: number, payload: { parent_id: number | null; position: number | null }) =>
    request<KnowledgeEntry[]>(`/knowledge/${id}/move`, { method: 'POST', body: JSON.stringify(payload) }),
  flowcharts: () => request<Flowchart[]>('/flowcharts'),
  flowchart: (id: number) => request<FlowchartDetail>(`/flowcharts/${id}`),
  createFlowchart: (payload: { name: string; description?: string; folder_id?: number | null }) =>
    request<Flowchart>('/flowcharts', { method: 'POST', body: JSON.stringify(payload) }),
  updateFlowchart: (id: number, payload: Partial<{ name: string; description: string; folder_id: number | null }>) =>
    request<Flowchart>(`/flowcharts/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  /** Moves/reorders a flowchart. Resolves to the destination folder's flowcharts in their new order. */
  moveFlowchart: (id: number, payload: { folder_id: number | null; position: number | null }) =>
    request<Flowchart[]>(`/flowcharts/${id}/move`, { method: 'POST', body: JSON.stringify(payload) }),
  renameFlowchart: (id: number, name: string) => request<Flowchart>(`/flowcharts/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }, true),
  deleteFlowchart: (id: number) => request<void>(`/flowcharts/${id}`, { method: 'DELETE' }, true),
  createDetailedFlowchart: (nodeId: number) => request<Flowchart>(`/flow-nodes/${nodeId}/detail`, { method: 'POST' }),
  workspaceSearch: (q: string, signal?: AbortSignal) => request<WorkspaceSearchResult[]>(`/workspace/search?q=${encodeURIComponent(q)}`, { signal }),
  trash: () => request<TrashItem[]>('/workspace/trash'),
  trashConcept: (id: number) => request<void>(`/workspace/concepts/${id}`, { method: 'DELETE' }, true),
  renameConcept: (id: number, name: string) => request<Concept>(`/workspace/concepts/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }, true),
  moveConcept: (id: number, payload: { folder_id: number | null; entry_id?: number | null }) => request<KnowledgeEntry>(`/workspace/concepts/${id}/move`, { method: 'POST', body: JSON.stringify(payload) }, true),
  restoreTrash: (id: number) => request<{ notice: string | null }>(`/workspace/trash/${id}/restore`, { method: 'POST' }, true),
  replayWorkspace: (id: number, redo: boolean) => request<{ changes: WorkspaceChanges }>(`/workspace/history/${id}/${redo ? 'redo' : 'undo'}`, { method: 'POST' }),
  reorganizeFlowchart: (id: number) => request<void>(`/flowcharts/${id}/reorganize`, { method: 'POST' }),
  createFlowNode: (
    flowchartId: number,
    payload: {
      label: string;
      description?: string;
      node_type?: FlowNodeType;
      concept_id?: number | null;
      child_flowchart_id?: number | null;
      x?: number | null;
      y?: number | null;
    },
  ) => request<FlowNode>(`/flowcharts/${flowchartId}/nodes`, { method: 'POST', body: JSON.stringify(payload) }).then((created) => {
    const action = historyStore.getSnapshot().undo.at(-1);
    if (action) creationActions.set(created.id, action.id);
    return created;
  }),
  updateFlowNode: (
    id: number,
    payload: Partial<{
      label: string;
      description: string;
      node_type: FlowNodeType;
      concept_id: number | null;
      child_flowchart_id: number | null;
      x: number | null;
      y: number | null;
    }>,
  ) => {
    const group = Object.keys(payload).length === 1 && payload.label !== undefined ? creationActions.get(id) : undefined;
    creationActions.delete(id);
    return request<FlowNode>(`/flow-nodes/${id}`, { method: 'PATCH', body: JSON.stringify(payload), ...(group ? { headers: { 'X-Workspace-Group': String(group) } } : {}) });
  },
  deleteFlowNode: (id: number) => request<void>(`/flow-nodes/${id}`, { method: 'DELETE' }),
  createFlowEdge: (
    flowchartId: number,
    payload: {
      source_node_id: number;
      target_node_id: number;
      edge_type?: FlowEdgeType;
      label?: string | null;
      description?: string | null;
    },
  ) => request<FlowEdge>(`/flowcharts/${flowchartId}/edges`, { method: 'POST', body: JSON.stringify(payload) }),
  updateFlowEdge: (id: number, payload: Partial<{ edge_type: FlowEdgeType; label: string | null; description: string | null }>) =>
    request<FlowEdge>(`/flow-edges/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteFlowEdge: (id: number) => request<void>(`/flow-edges/${id}`, { method: 'DELETE' }),
  listGraphViews: (rootConceptId: number) =>
    request<GraphView[]>(`/graph-views?root_concept_id=${rootConceptId}`),
  createGraphView: (payload: { root_concept_id: number; name: string; view_type?: string; sort_order?: number }) =>
    request<GraphView>('/graph-views', { method: 'POST', body: JSON.stringify(payload) }),
  getGraphView: (id: number) => request<GraphViewDetail>(`/graph-views/${id}`),
  updateGraphView: (id: number, payload: Partial<{ name: string; sort_order: number }>) =>
    request<GraphView>(`/graph-views/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteGraphView: (id: number) => request<void>(`/graph-views/${id}`, { method: 'DELETE' }),
  addGraphViewNode: (
    viewId: number,
    payload: { concept_id: number | null; label: string; node_type: GraphViewNodeType; x: number; y: number },
  ) => request<GraphViewNode>(`/graph-views/${viewId}/nodes`, { method: 'POST', body: JSON.stringify(payload) }),
  updateGraphViewNode: (id: number, payload: Partial<{ label: string; x: number; y: number }>) =>
    request<GraphViewNode>(`/graph-view-nodes/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteGraphViewNode: (id: number) => request<void>(`/graph-view-nodes/${id}`, { method: 'DELETE' }),
  createGraphViewEdge: (
    viewId: number,
    payload: { source_view_node_id: number; target_view_node_id: number; label?: string | null; relationship_type?: string | null },
  ) => request<GraphViewEdge>(`/graph-views/${viewId}/edges`, { method: 'POST', body: JSON.stringify(payload) }),
  updateGraphViewEdge: (id: number, payload: Partial<{ label: string | null; relationship_type: string | null }>) =>
    request<GraphViewEdge>(`/graph-view-edges/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteGraphViewEdge: (id: number) => request<void>(`/graph-view-edges/${id}`, { method: 'DELETE' }),
  // Optional memory recall. Deliberately outside the workspace-edit paths, so it never enters undo / redo.
  recordViews: (nodeIds: number[]) => request<void>('/recall/views', { method: 'POST', body: JSON.stringify({ node_ids: nodeIds }) }),
  recallPlan: (flowchartId: number) => request<RecallPlan>(`/recall/flowcharts/${flowchartId}/plan`),
  recordRecallResult: (nodeId: number, knew: boolean) =>
    request<FlowNodeMemory>('/recall/results', { method: 'POST', body: JSON.stringify({ node_id: nodeId, knew }) }),
  recallRecommendations: () => request<RecallRecommendation[]>('/recall/recommendations'),
  recallConcepts: () => request<ConceptRecallItem[]>('/recall/concepts'),
  conceptRecall: (conceptId: number) => request<ConceptRecallPage>(`/recall/concepts/${conceptId}`),
  recordConceptRecall: (conceptId: number, attribute: string, grade: Rating) =>
    request<void>(`/recall/concepts/${conceptId}/results`, { method: 'POST', body: JSON.stringify({ attribute, grade }) }),
  recallDashboard: (days: number) => request<RecallDashboard>(`/recall/dashboard?days=${days}`),
  recallReviewList: () => request<RecallReviewItem[]>('/recall/review-list'),
  /** Every note; or one page of the Journal, newest first (to load it as you scroll). */
  notes: (page?: { offset: number; limit: number }) => request<Note[]>(page ? `/notes?offset=${page.offset}&limit=${page.limit}` : '/notes'),
  note: (id: number) => afterSaves(() => request<NoteDetail>(`/notes/${id}`)),
  createNote: (payload: { name: string; folder_id: number | null }) =>
    request<NoteDetail>('/notes', { method: 'POST', body: JSON.stringify(payload) }),
  /** group: an earlier action id to fold this save into, so one Undo reverts a whole editing session. base: the version
   * the blocks were edited from; refused (409, changed_elsewhere) if the note has changed since. */
  updateNote: (id: number, payload: Partial<{ name: string; blocks: NoteBlock[]; base: string }>, group?: number) =>
    saveOutline<NoteDetail>(`/notes/${id}`, payload, group),
  renameNote: (id: number, name: string) => request<NoteDetail>(`/notes/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }, true),
  moveNote: (id: number, payload: { folder_id: number | null; position: number | null }) =>
    request<Note>(`/notes/${id}/move`, { method: 'POST', body: JSON.stringify(payload) }, true),
  trashNote: (id: number) => request<void>(`/notes/${id}`, { method: 'DELETE' }, true),
  /** Today's daily note (the browser's local date), created on first use. */
  journalToday: (day: string, name?: string) => request<NoteDetail>('/journal/today', { method: 'POST', body: JSON.stringify({ date: day, ...(name ? { name } : {}) }) }),
  promoteSuggestion: (noteId: number, blockId: string) => request<PromoteSuggestion>(`/notes/${noteId}/blocks/${encodeURIComponent(blockId)}/suggestion`),
  /** Moves a special bullet's branch into the file system; one undo step. */
  promote: (noteId: number, payload: PromoteRequest) =>
    request<PromoteResult>(`/notes/${noteId}/promote`, { method: 'POST', body: JSON.stringify(payload) }, true),
  origin: (kind: 'concept' | 'note' | 'flowchart', itemId: number) => request<PromotionOrigin | null>(`/origins/${kind}/${itemId}`),
  vaults: () => request<Vault[]>('/vaults'),
  createVault: (name: string) => request<Vault>('/vaults', { method: 'POST', body: JSON.stringify({ name }) }),
  renameVault: (id: number, name: string) => request<Vault>(`/vaults/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  setAttributes: (id: number, attributes: string[]) => request<Vault>(`/vaults/${id}`, { method: 'PATCH', body: JSON.stringify({ attributes }) }),
  setRecallAttributes: (id: number, names: string[]) => request<Vault>(`/vaults/${id}`, { method: 'PATCH', body: JSON.stringify({ recall_attributes: names }) }),
  deleteVault: (id: number) => request<void>(`/vaults/${id}`, { method: 'DELETE' }),
  conceptMentions: (conceptId: number) => request<ConceptMentions>(`/concepts/${conceptId}/mentions`),
  /** A concept created by citing it in an outline; only the name is required. */
  createWorkspaceConcept: (payload: { name: string; blocks?: NoteBlock[]; folder_name?: string; near?: number[] }) =>
    request<Concept>('/workspace/concepts', { method: 'POST', body: JSON.stringify(payload) }, true),
  /** Opened: no longer marked new. Not an edit, so not in undo history. */
  seen: (kind: 'note' | 'flowchart' | 'concept', id: number) => request<void>('/seen', { method: 'POST', body: JSON.stringify({ kind, id }) }),
  /** Saves a concept's page; its description and outgoing relationships follow from it. base: as for updateNote. */
  updateConceptPage: (id: number, blocks: NoteBlock[], group?: number, base?: string) =>
    saveOutline<Concept>(`/workspace/concepts/${id}`, { blocks, ...(base ? { base } : {}) }, group),
  setConceptType: (id: number, conceptType: ConceptType) =>
    request<Concept>(`/workspace/concepts/${id}`, { method: 'PATCH', body: JSON.stringify({ concept_type: conceptType }) }, true),
  addToRecall: (flowchartId: number) => request<void>(`/recall/flowcharts/${flowchartId}`, { method: 'POST' }),
  removeFromRecall: (flowchartId: number) => request<void>(`/recall/flowcharts/${flowchartId}`, { method: 'DELETE' }),
};

