import type { FlowchartViewState } from '../flowchart/viewStateStore';

export type WorkspaceChanges = { entries: boolean; flowcharts: boolean; diagram_ids: number[]; trash?: boolean; concepts?: boolean; notes?: boolean };
export type HistoryContext = {
  flowchartId: number | null;
  selection: { kind: 'node' | 'edge'; id: number } | null;
  view?: FlowchartViewState;
};
export type WorkspaceChange = { changes: WorkspaceChanges; context?: HistoryContext; notice?: string | null; replay?: boolean };
export type HistoryAction = { id: number; label: string; changes: WorkspaceChanges; before?: HistoryContext; after?: HistoryContext };
type State = { undo: HistoryAction[]; redo: HistoryAction[]; busy: boolean; pendingEdits: number; error: string | null };

export const workspaceSession = globalThis.crypto?.randomUUID?.() ?? `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;
let state: State = { undo: [], redo: [], busy: false, pendingEdits: 0, error: null };
const subscribers = new Set<() => void>();
const changes = new Set<(change: WorkspaceChange) => void>();
let provider: (() => HistoryContext) | undefined;
let pendingContext: HistoryContext | undefined;
const clone = <T,>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;

function publish(next: State) {
  state = next;
  subscribers.forEach((listener) => listener());
}

export const historyStore = {
  getSnapshot: () => state,
  subscribe: (listener: () => void) => { subscribers.add(listener); return () => { subscribers.delete(listener); }; },
};

export function registerHistoryContext(next: () => HistoryContext) {
  provider = next;
  return () => { if (provider === next) provider = undefined; };
}

export function captureHistoryContext() {
  const captured = pendingContext ?? provider?.();
  pendingContext = undefined;
  return clone(captured);
}

export function rememberGestureStart() {
  pendingContext = clone(provider?.());
}

export function recordHistory(action: Omit<HistoryAction, 'after'>) {
  const previous = state.undo.at(-1);
  const undo = previous?.id === action.id
    ? [...state.undo.slice(0, -1), { ...action, before: previous.before }]
    : [...state.undo, action].slice(-100);
  publish({ ...state, undo, redo: [], error: null });
}

export function beginWorkspaceEdit() {
  if (state.busy) throw new Error('Undo or Redo is still saving. Try again in a moment.');
  publish({ ...state, pendingEdits: state.pendingEdits + 1 });
  return () => publish({ ...state, pendingEdits: Math.max(0, state.pendingEdits - 1) });
}

export function subscribeWorkspaceChanges(listener: (change: WorkspaceChange) => void) {
  changes.add(listener);
  return () => { changes.delete(listener); };
}

export function emitWorkspaceChange(change: WorkspaceChange) {
  changes.forEach((listener) => listener(change));
}

/** Resolves once nothing is being saved, undone or redone. */
function settled() {
  return new Promise<void>((resolve) => {
    const stop = historyStore.subscribe(() => { if (!state.busy && !state.pendingEdits) { stop(); resolve(); } });
  });
}

/** Undoes or redoes the latest action. Asked while something is still saving, it waits for that first. */
export async function replayHistory(redo: boolean, execute: (id: number, redo: boolean) => Promise<{ changes: WorkspaceChanges }>) {
  while (state.busy || state.pendingEdits) await settled();
  const action = (redo ? state.redo : state.undo).at(-1);
  if (!action) return;
  const current = clone(provider?.());
  publish({ ...state, busy: true, error: null });
  try {
    const result = await execute(action.id, redo);
    if (redo) {
      publish({ ...state, undo: [...state.undo, action].slice(-100), redo: state.redo.slice(0, -1), busy: false, error: null });
    } else {
      action.after = current;
      publish({ ...state, undo: state.undo.slice(0, -1), redo: [...state.redo, action], busy: false, error: null });
    }
    emitWorkspaceChange({ changes: result.changes, context: clone(redo ? action.after : action.before), replay: true });
  } catch (error) {
    publish({ ...state, busy: false, error: error instanceof Error ? error.message : 'Could not update history' });
  }
}
