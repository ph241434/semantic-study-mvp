import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GraphResponse, WorkspaceSearchResult } from './types';

vi.mock('./components/GraphCanvas', () => ({
  GraphCanvas: () => <div data-testid="mock-graph-canvas" />,
}));

vi.mock('./components/PersonalGraphPane', () => ({
  PersonalGraphPane: () => <div data-testid="mock-personal-graph-pane" />,
}));

vi.mock('./flowchart/FlowchartCanvas', () => ({
  FlowchartCanvas: ({ detail, selectedNodeId }: { detail: { flowchart: { id: number; name: string } }; selectedNodeId?: number }) => (
    <div data-testid="mock-flowchart-canvas" data-flowchart-id={detail.flowchart.id} data-selected-node={selectedNodeId ?? ''} />
  ),
}));

vi.mock('./api/client', () => ({
  api: {
    notes: vi.fn(),
    knowledge: vi.fn(),
    graph: vi.fn(),
    flowcharts: vi.fn(),
    flowchart: vi.fn(),
    concepts: vi.fn(),
    relationships: vi.fn(),
    workspaceSearch: vi.fn(),
    conceptMentions: vi.fn(),
    vaults: vi.fn(),
    journalToday: vi.fn(),
    origin: vi.fn(),
    note: vi.fn(),
  },
}));

import { api } from './api/client';
import App from './App';
import { emitWorkspaceChange } from './workspace/history';
import { HELP_STORAGE_KEY } from './workspace/WorkspaceHelp';

const entries = [
  { id: 1, parent_id: null, name: 'Algorithms', entry_type: 'folder' as const, concept_id: null, sort_order: 0 },
  { id: 2, parent_id: null, name: 'Cybersecurity', entry_type: 'folder' as const, concept_id: null, sort_order: 1 },
  { id: 3, parent_id: 2, name: 'Cryptography', entry_type: 'folder' as const, concept_id: null, sort_order: 0 },
  {
    id: 4,
    parent_id: 3,
    name: 'Asymmetric Encryption',
    entry_type: 'concept' as const,
    concept_id: 101,
    sort_order: 0,
  },
];

const graphResponse: GraphResponse = {
  center_id: 101,
  depth: 1,
  nodes: [
    {
      id: 101,
      name: 'Asymmetric Encryption',
      description: 'Uses a public/private key pair.',
      concept_type: 'concept',
      mastery_score: 0,
      confidence: 0.3,
      created_at: '2026-09-17T00:00:00Z',
      updated_at: '2026-09-17T00:00:00Z',
      last_reviewed_at: null,
      next_review_at: null,
      review_interval_days: 1,
    },
  ],
  relationships: [],
};

const flowchartSummary = {
  id: 5,
  name: 'Gmail Encryption System',
  description: '',
  folder_id: 3,
  sort_order: 0,
  node_count: 1,
  edge_count: 0,
  used_by_count: 0,
  created_at: '',
  updated_at: '',
};

async function openKnowledgeBrowser() {
  await screen.findByTestId('mock-flowchart-canvas');
  // Retain coverage for legacy history links without exposing a new entry point in the workspace.
  act(() => window.dispatchEvent(new PopStateEvent('popstate', { state: { mode: 'filesystem', folderId: null } })));
  await screen.findByTestId('knowledge-list');
}

describe('App top-level navigation', () => {
  it('lets a failed initial API connection be retried without reloading the page', async () => {
    vi.mocked(api.knowledge).mockRejectedValueOnce(new Error('Local API unavailable'));
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Local API unavailable');
    expect(api.knowledge).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry connection' }));
    expect(await screen.findByTestId('flowchart-page')).toBeInTheDocument();
    expect(api.knowledge).toHaveBeenCalledTimes(2);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem(HELP_STORAGE_KEY, JSON.stringify({ seen: true, showOnStartup: false }));
    window.history.replaceState(null, '', '/');
    vi.mocked(api.knowledge).mockResolvedValue(entries);
    vi.mocked(api.graph).mockResolvedValue(graphResponse);
    vi.mocked(api.flowcharts).mockResolvedValue([flowchartSummary]);
    vi.mocked(api.flowchart).mockResolvedValue({ flowchart: flowchartSummary, nodes: [], edges: [] });
    vi.mocked(api.concepts).mockResolvedValue([]);
    vi.mocked(api.relationships).mockResolvedValue([]);
    vi.mocked(api.notes).mockResolvedValue([]);
    vi.mocked(api.vaults).mockResolvedValue([{ id: 1, name: 'My vault', sort_order: 0 }]);
    // The app starts on today's note; most tests here are about the canvas, so that request fails quietly.
    vi.mocked(api.journalToday).mockRejectedValue(new Error('offline'));
    vi.mocked(api.origin).mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    localStorage.removeItem(HELP_STORAGE_KEY);
    vi.restoreAllMocks();
  });

  it('opens on the flowchart workspace, not the knowledge browser or a concept graph', async () => {
    render(<App />);

    expect(await screen.findByTestId('mock-flowchart-canvas')).toHaveAttribute('data-flowchart-id', '5');
    expect(screen.getByTestId('flow-breadcrumb')).toBeEmptyDOMElement();
    expect(screen.queryByRole('button', { name: 'Knowledge browser' })).not.toBeInTheDocument();
    // Trash and Help live in Settings now.
    expect(screen.queryByRole('button', { name: 'Help' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Trash' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    expect(within(settings).getByRole('button', { name: 'Open Trash' })).toBeInTheDocument();
    expect(within(settings).getByRole('button', { name: 'Help' })).toBeInTheDocument();
    // Every / command and shortcut, from Settings.
    fireEvent.click(within(settings).getByRole('button', { name: 'Commands and shortcuts' }));
    const guide = screen.getByRole('dialog', { name: 'Commands and shortcuts' });
    for (const text of ['/new', '/add', '/link', '/question: …', '/uses: [[Heap]]', 'Settings › Attributes', 'Alt N', 'Ctrl K', 'F2']) expect(guide).toHaveTextContent(text);
    fireEvent.keyDown(guide, { key: 'Escape' });
    expect(screen.queryByTestId('knowledge-list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mock-graph-canvas')).not.toBeInTheDocument();
  });

  it("opens on today's journal note", async () => {
    const today = { id: 11, name: 'Wed 4 Nov 2026', folder_id: null, sort_order: 0, created_at: '', updated_at: '', journal_date: '2026-11-04', blocks: [] };
    vi.mocked(api.journalToday).mockResolvedValue(today);
    vi.mocked(api.note).mockResolvedValue(today);
    render(<App />);
    const editor = await screen.findByTestId('note-editor');
    expect(within(editor).getByRole('textbox', { name: 'Note title' })).toHaveValue('Wed 4 Nov 2026');
    expect(api.journalToday).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), expect.stringMatching(/ \d{1,2}:\d{2}/));
  });

  it('takes a message down once an undo may have undone what it says', async () => {
    render(<App />);
    await screen.findByRole('group', { name: 'Workspace actions' });
    const nothing = { entries: false, flowcharts: false, diagram_ids: [] };
    act(() => emitWorkspaceChange({ changes: nothing, notice: 'Created “Prim” in Graphs' }));
    expect(screen.getByText('Created “Prim” in Graphs')).toBeInTheDocument();
    act(() => emitWorkspaceChange({ changes: nothing, replay: true }));
    expect(screen.queryByText('Created “Prim” in Graphs')).not.toBeInTheDocument();
  });

  it('preserves legacy knowledge history links and the way back without a workspace entry point', async () => {
    render(<App />);
    await openKnowledgeBrowser();

    const list = screen.getByTestId('knowledge-list');
    expect(list).toHaveTextContent('Algorithms');
    expect(list).toHaveTextContent('Cybersecurity');

    fireEvent.click(screen.getByRole('button', { name: 'Flowcharts' }));
    expect(await screen.findByTestId('mock-flowchart-canvas')).toBeInTheDocument();
  });

  it('opens Help only on the first visit and always permits manual reopening', async () => {
    localStorage.removeItem(HELP_STORAGE_KEY);
    const first = render(<App />);
    const help = await screen.findByRole('dialog', { name: 'Help' });
    expect(within(help).getByRole('heading', { name: 'Files and Diagrams' })).toBeInTheDocument();
    expect(within(help).getByRole('checkbox', { name: 'Show Help on startup' })).not.toBeChecked();
    fireEvent.click(within(help).getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    first.unmount();
    render(<App />);
    await screen.findByTestId('mock-flowchart-canvas');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('button', { name: 'Help' }));
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Help' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('remembers the startup preference across visits, including an empty workspace', async () => {
    vi.mocked(api.flowcharts).mockResolvedValue([]);
    const first = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('button', { name: 'Help' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Help on startup' }));
    first.unmount();
    const next = render(<App />);
    const help = await screen.findByRole('dialog', { name: 'Help' });
    expect(within(help).getByRole('checkbox')).toBeChecked();
    fireEvent.click(within(help).getByRole('checkbox'));
    next.unmount();
    render(<App />);
    await screen.findByRole('button', { name: 'Create your first flowchart' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opening a concept file from the knowledge browser switches to the concept graph with the combined breadcrumb', async () => {
    render(<App />);
    await openKnowledgeBrowser();

    fireEvent.click(screen.getByRole('button', { name: 'Cybersecurity' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cryptography' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Asymmetric Encryption' }));

    const breadcrumb = await screen.findByTestId('graph-breadcrumb');
    expect(breadcrumb).toHaveTextContent('Knowledge');
    expect(breadcrumb).toHaveTextContent('Cybersecurity');
    expect(breadcrumb).toHaveTextContent('Cryptography');
    expect(breadcrumb).toHaveTextContent('Asymmetric Encryption');

    // The concept explorer links back to the workspace too.
    fireEvent.click(screen.getByRole('button', { name: 'Flowcharts' }));
    expect(await screen.findByTestId('mock-flowchart-canvas')).toBeInTheDocument();
  });

  it('returns to the correct filesystem folder on browser back (popstate)', async () => {
    render(<App />);
    await openKnowledgeBrowser();

    fireEvent.click(screen.getByRole('button', { name: 'Cybersecurity' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cryptography' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Asymmetric Encryption' }));
    await screen.findByTestId('graph-breadcrumb');

    window.dispatchEvent(new PopStateEvent('popstate', { state: { mode: 'filesystem', folderId: 3 } }));

    await waitFor(() => expect(screen.getByTestId('knowledge-list')).toHaveTextContent('Asymmetric Encryption'));
    expect(screen.getByTestId('knowledge-breadcrumb')).toHaveTextContent('Cryptography');
  });

  it('returns to the flowchart workspace on browser back (popstate)', async () => {
    render(<App />);
    await openKnowledgeBrowser();

    window.dispatchEvent(new PopStateEvent('popstate', { state: { mode: 'flowchart' } }));
    expect(await screen.findByTestId('mock-flowchart-canvas')).toBeInTheDocument();
  });

  it.each(['folder', 'flowchart', 'node', 'concept'] as const)('routes global %s search results from the knowledge browser', async (kind) => {
    const targetChart = { ...flowchartSummary, id: 6, name: 'Target diagram' };
    const result: WorkspaceSearchResult = { kind, id: kind === 'folder' ? 3 : kind === 'concept' ? 101 : kind === 'node' ? 12 : 6, title: 'Target result', path: [{ id: 2, name: 'Cybersecurity' }, { id: 3, name: 'Cryptography' }], flowchart_id: 6, node_id: 12, concept_id: 101 };
    vi.mocked(api.workspaceSearch).mockResolvedValue([result]);
    vi.mocked(api.flowcharts).mockResolvedValue([flowchartSummary, targetChart]);
    vi.mocked(api.flowchart).mockImplementation(async (id) => ({ flowchart: id === 6 ? targetChart : flowchartSummary, nodes: [], edges: [] }));
    const targetConcept = { id: 101, name: 'Target result', description: 'The summary.', concept_type: 'concept' as const, mastery_score: 0, confidence: 0.3, created_at: '', updated_at: '', last_reviewed_at: null, next_review_at: null, review_interval_days: 1, blocks: [{ id: 'a', text: 'The summary.', depth: 0, collapsed: false }] };
    vi.mocked(api.concepts).mockResolvedValue([targetConcept]);
    vi.mocked(api.conceptMentions).mockResolvedValue({ concept_id: 101, notes: [], steps: [], pages: [] });
    render(<App />); await openKnowledgeBrowser();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Target' } });
    fireEvent.click(await screen.findByRole('option', { name: /Target result/ }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    if (kind === 'concept') {
      // A concept opens its own page in the workspace, not the old graph screen.
      const page = await screen.findByTestId('concept-page');
      expect(within(page).getByRole('textbox', { name: 'Concept name' })).toHaveValue('Target result');
      expect(page).toHaveTextContent('The summary.');
      expect(api.graph).not.toHaveBeenCalled();
    } else if (kind === 'folder') {
      expect(await screen.findByRole('heading', { name: 'Cryptography' })).toBeInTheDocument(); // the folder is open
    } else {
      await waitFor(() => expect(screen.getByTestId('mock-flowchart-canvas')).toHaveAttribute('data-flowchart-id', '6'));
      expect(screen.getByTestId('mock-flowchart-canvas')).toHaveAttribute('data-selected-node', kind === 'node' ? '12' : '');
    }
  });
});
