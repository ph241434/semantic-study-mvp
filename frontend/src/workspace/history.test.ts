import { beforeEach, describe, expect, it, vi } from 'vitest';

const changes = { entries: true, flowcharts: false, diagram_ids: [] };
let history: typeof import('./history');
beforeEach(async () => { vi.resetModules(); history = await import('./history'); });

describe('browser-session workspace history', () => {
  it('groups create-and-name, retains the first context, and limits history to 100 actions', () => {
    history.recordHistory({ id: 1, label: 'Create step', changes, before: { flowchartId: 3, selection: null } });
    history.recordHistory({ id: 1, label: 'Create step', changes, before: { flowchartId: 4, selection: null } });
    expect(history.historyStore.getSnapshot().undo).toHaveLength(1);
    expect(history.historyStore.getSnapshot().undo[0].before?.flowchartId).toBe(3);
    for (let id = 2; id <= 105; id++) history.recordHistory({ id, label: 'Edit', changes });
    expect(history.historyStore.getSnapshot().undo).toHaveLength(100);
    expect(history.historyStore.getSnapshot().undo[0].id).toBe(6);
  });

  it('undoes/redoes in order and restores selection and viewport context', async () => {
    let current = { flowchartId: 1, selection: null, view: undefined } as import('./history').HistoryContext;
    history.registerHistoryContext(() => current);
    const listener = vi.fn(); history.subscribeWorkspaceChanges(listener);
    history.recordHistory({ id: 2, label: 'Move step', changes, before: { flowchartId: 1, selection: { kind: 'node', id: 12 } } });
    current = { flowchartId: 1, selection: { kind: 'edge', id: 9 } };
    const execute = vi.fn().mockResolvedValue({ changes });
    await history.replayHistory(false, execute);
    expect(execute).toHaveBeenCalledWith(2, false);
    expect(listener.mock.calls[0][0].context.selection).toEqual({ kind: 'node', id: 12 });
    expect(history.historyStore.getSnapshot().redo).toHaveLength(1);
    await history.replayHistory(true, execute);
    expect(listener.mock.calls[1][0].context.selection).toEqual({ kind: 'edge', id: 9 });
    expect(history.historyStore.getSnapshot().redo).toHaveLength(0);
  });

  it('keeps both stacks intact after a failed/conflicting request', async () => {
    history.recordHistory({ id: 8, label: 'Rename', changes });
    await history.replayHistory(false, vi.fn().mockRejectedValue(new Error('Changed elsewhere')));
    expect(history.historyStore.getSnapshot()).toMatchObject({ busy: false, error: 'Changed elsewhere', redo: [] });
    expect(history.historyStore.getSnapshot().undo[0].id).toBe(8);
  });

  it('clears Redo only after a new successful edit and captures gestures only once', async () => {
    const provider = vi.fn().mockReturnValue({ flowchartId: 2, selection: null });
    history.registerHistoryContext(provider);
    history.rememberGestureStart();
    provider.mockReturnValue({ flowchartId: 4, selection: null });
    expect(history.captureHistoryContext()?.flowchartId).toBe(2);
    expect(history.captureHistoryContext()?.flowchartId).toBe(4);
    history.recordHistory({ id: 1, label: 'Create', changes });
    await history.replayHistory(false, vi.fn().mockResolvedValue({ changes }));
    expect(history.historyStore.getSnapshot().redo).toHaveLength(1);
    history.recordHistory({ id: 2, label: 'New edit', changes });
    expect(history.historyStore.getSnapshot().redo).toHaveLength(0);
  });

  it('starts with an empty stack in a new page session', async () => {
    history.recordHistory({ id: 4, label: 'Edit', changes });
    const oldSession = history.workspaceSession;
    vi.resetModules();
    const next = await import('./history');
    expect(next.historyStore.getSnapshot().undo).toEqual([]);
    expect(next.workspaceSession).not.toBe(oldSession);
  });

  it('waits for an edit that is saving before undoing, and permits no edits during replay', async () => {
    history.recordHistory({ id: 1, label: 'Edit', changes });
    const finish = history.beginWorkspaceEdit();
    const execute = vi.fn().mockResolvedValue({ changes });
    const waiting = history.replayHistory(false, execute);
    await Promise.resolve();
    expect(execute).not.toHaveBeenCalled();
    history.recordHistory({ id: 2, label: 'The edit being saved', changes });
    finish();
    await waiting;
    expect(execute.mock.calls).toEqual([[2, false]]);
    let complete!: (value: { changes: typeof changes }) => void;
    execute.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
    const replay = history.replayHistory(false, execute);
    expect(() => history.beginWorkspaceEdit()).toThrow('Undo or Redo is still saving');
    complete({ changes }); await replay;
    expect(history.historyStore.getSnapshot().pendingEdits).toBe(0);
  });

  it('keeps every quick press, one after another', async () => {
    history.recordHistory({ id: 1, label: 'First', changes });
    history.recordHistory({ id: 2, label: 'Second', changes });
    const execute = vi.fn().mockImplementation(() => new Promise((resolve) => { setTimeout(() => resolve({ changes }), 5); }));
    await Promise.all([history.replayHistory(false, execute), history.replayHistory(false, execute), history.replayHistory(true, execute), history.replayHistory(true, execute)]);
    expect(execute.mock.calls).toEqual([[2, false], [1, false], [1, true], [2, true]]);
  });
});
