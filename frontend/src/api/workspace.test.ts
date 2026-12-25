import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let api: typeof import('./client').api;
let history: typeof import('../workspace/history');
const changes = { entries: false, flowcharts: true, diagram_ids: [1] };
const response = (value: unknown, actionId?: number) => new Response(JSON.stringify(value), { status: 200, headers: actionId ? { 'X-Workspace-Action': String(actionId), 'X-Workspace-Label': encodeURIComponent('Create step'), 'X-Workspace-Changes': JSON.stringify(changes) } : {} });
beforeEach(async () => { vi.resetModules(); ({ api } = await import('./client')); history = await import('../workspace/history'); vi.stubGlobal('fetch', vi.fn()); });
afterEach(() => vi.unstubAllGlobals());

describe('workspace response metadata', () => {
  it('uses IPv4 loopback and explains a stopped local backend without creating history', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(api.knowledge()).rejects.toThrow('Cannot reach the local API at http://127.0.0.1:8000');
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:8000/knowledge', expect.any(Object));
    expect(history.historyStore.getSnapshot().undo).toEqual([]);
  });

  it('preserves cancellation instead of reporting a connection failure', async () => {
    const controller = new AbortController(); controller.abort();
    const aborted = new DOMException('Aborted', 'AbortError');
    vi.mocked(fetch).mockRejectedValueOnce(aborted);
    await expect(api.workspaceSearch('Old search', controller.signal)).rejects.toBe(aborted);
  });
  it('saves an outline so it finishes after the tab closes, and opens notes only once their saves are in', async () => {
    let finish!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(response({ id: 3, version: 'v2' }));
    const save = api.updateNote(3, { blocks: [], base: 'v1' }, 5);
    const open = api.note(3);
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ method: 'PATCH', keepalive: true, body: JSON.stringify({ blocks: [], base: 'v1' }), headers: { 'X-Workspace-Group': '5' } });
    finish(response({ id: 3, version: 'v2' }));
    await save;
    expect(await open).toMatchObject({ version: 'v2' });
    vi.mocked(fetch).mockResolvedValueOnce(response({ id: 3 }));
    await api.updateNote(3, { blocks: [{ id: 'a', text: 'x'.repeat(70_000), depth: 0, collapsed: false }] });
    expect(vi.mocked(fetch).mock.calls.at(-1)![1]!.keepalive).toBe(false); // browsers refuse larger ones
  });
  it('sends a browser-session id, groups inline naming with creation, and does not record failures', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ id: 12 }, 7)).mockResolvedValueOnce(response({ id: 12, label: 'Named' }, 7)).mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'Rejected' }), { status: 409 }));
    await api.createFlowNode(1, { label: 'New step' });
    await api.updateFlowNode(12, { label: 'Named' });
    const options = vi.mocked(fetch).mock.calls[1][1]!;
    expect(options.headers).toMatchObject({ 'X-Workspace-Session': history.workspaceSession, 'X-Workspace-Group': '7' });
    expect(history.historyStore.getSnapshot().undo).toHaveLength(1);
    await expect(api.updateFlowNode(12, { label: 'Failure' })).rejects.toThrow('Rejected');
    expect(history.historyStore.getSnapshot().undo).toHaveLength(1);
  });

  it('does not turn navigation, searches, or semantic edits into history actions', async () => {
    vi.mocked(fetch).mockImplementation(async () => response([]));
    await api.workspaceSearch('test'); await api.flowcharts();
    await api.createConcept({ name: 'Outside history', description: '', concept_type: 'concept' });
    expect(history.historyStore.getSnapshot().undo).toEqual([]);
  });

  it('records and announces concept renames and file moves through the workspace API', async () => {
    const listener = vi.fn(); history.subscribeWorkspaceChanges(listener);
    vi.mocked(fetch).mockResolvedValueOnce(response({ id: 7, name: 'Renamed' }, 8)).mockResolvedValueOnce(response({ id: 42, concept_id: 7, parent_id: 2 }, 9));
    await api.renameConcept(7, 'Renamed');
    await api.moveConcept(7, { folder_id: 2, entry_id: 42 });
    expect(vi.mocked(fetch).mock.calls[0][0]).toMatch(/\/workspace\/concepts\/7$/);
    expect(vi.mocked(fetch).mock.calls[1][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ folder_id: 2, entry_id: 42 }) });
    expect(history.historyStore.getSnapshot().undo.map((action) => action.id)).toEqual([8, 9]);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
