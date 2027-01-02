import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Concept, FlowNode, Flowchart, FlowchartDetail, KnowledgeEntry, Note, Relationship } from '../types';

// The real canvas needs browser layout APIs; here it only reports what it was asked to draw and counts its renders.
const canvasRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../flowchart/FlowchartCanvas', () => ({
  FlowchartCanvas: ({
    detail,
    layoutRevision,
    selectedNodeId,
    editingNodeId,
    onSelectNode,
    onSelectEdge,
    onClearSelection,
    onOpenDetail,
    onNodeMoved,
    onConnect,
    onRenameNode,
    onCancelEditNode,
    recall,
    onRecallAnswer,
  }: any) => {
    canvasRenders.count += 1;
    return (
      <div
        data-testid="mock-canvas"
        data-flowchart-id={detail.flowchart.id}
        data-node-count={detail.nodes.length}
        data-edge-count={detail.edges.length}
        data-selected={selectedNodeId ?? ''}
        data-editing={editingNodeId ?? ''}
        data-revision={layoutRevision}
      >
        {detail.nodes.map((node: FlowNode) => (
          <button key={node.id} type="button" data-recall={recall?.get(node.id) ?? ''} onClick={() => onSelectNode(node.id)} onDoubleClick={() => onOpenDetail(node.id)}>
            {node.label}
          </button>
        ))}
        {detail.nodes.filter((node: FlowNode) => recall?.get(node.id) === 'pending').map((node: FlowNode) => (
          <span key={`answer-${node.id}`}>
            <button type="button" onClick={() => onRecallAnswer(node.id, true)}>knew {node.label}</button>
            <button type="button" onClick={() => onRecallAnswer(node.id, false)}>missed {node.label}</button>
          </span>
        ))}
        {detail.edges.map((edge: any) => (
          <button key={edge.id} type="button" onClick={() => onSelectEdge(edge.id)}>
            edge {edge.id}
          </button>
        ))}
        <button type="button" onClick={() => onClearSelection()}>
          background
        </button>
        <button type="button" onClick={() => onNodeMoved(detail.nodes[0].id, { x: 12, y: 34 })}>
          drag first
        </button>
        <button type="button" onClick={() => onConnect(detail.nodes[2].id, detail.nodes[3].id)}>
          connect third to fourth
        </button>
        <button type="button" onClick={() => onConnect(detail.nodes[2].id, detail.nodes[0].id)}>
          connect third to first
        </button>
        {editingNodeId !== null && (
          <>
            <button type="button" onClick={() => onRenameNode(editingNodeId, 'Choose toppings')}>
              save inline rename
            </button>
            <button type="button" onClick={() => onCancelEditNode()}>
              cancel inline rename
            </button>
          </>
        )}
      </div>
    );
  },
}));

vi.mock('../api/client', () => ({
  api: {
    flowcharts: vi.fn(),
    flowchart: vi.fn(),
    concepts: vi.fn(),
    concept: vi.fn(),
    relationships: vi.fn(),
    createFlowchart: vi.fn(),
    createDetailedFlowchart: vi.fn(),
    createFlowNode: vi.fn(),
    createFlowEdge: vi.fn(),
    createKnowledgeEntry: vi.fn(),
    moveFlowchart: vi.fn(),
    moveKnowledgeEntry: vi.fn(),
    updateFlowNode: vi.fn(),
    updateFlowEdge: vi.fn(),
    deleteFlowNode: vi.fn(),
    deleteFlowEdge: vi.fn(),
    reorganizeFlowchart: vi.fn(),
    trashConcept: vi.fn(),
    renameConcept: vi.fn(),
    moveConcept: vi.fn(),
    recordViews: vi.fn(),
    recallPlan: vi.fn(),
    recordRecallResult: vi.fn(),
    recallRecommendations: vi.fn(),
    recallReviewList: vi.fn(),
    recallConcepts: vi.fn(),
    conceptRecall: vi.fn(),
    recordConceptRecall: vi.fn(),
    recallDashboard: vi.fn(),
    notes: vi.fn(),
    note: vi.fn(),
    createNote: vi.fn(),
    updateNote: vi.fn(),
    renameNote: vi.fn(),
    moveNote: vi.fn(),
    trashNote: vi.fn(),
    conceptMentions: vi.fn(),
    vaults: vi.fn(),
    createVault: vi.fn(),
    addToRecall: vi.fn(),
    removeFromRecall: vi.fn(),
    journalToday: vi.fn(),
    promote: vi.fn(),
    promoteSuggestion: vi.fn(),
    origin: vi.fn(),
    seen: vi.fn(),
    deleteFlowchart: vi.fn(),
  },
}));

import { api } from '../api/client';
import { HOVER_MS } from '../concepts/ConceptHover';
import { buildFolderTree } from '../flowchart/FlowNavigator';
import { createViewStateStore } from '../flowchart/viewStateStore';
import { FlowchartPage, NOTES_PAGE, pickInitialFlowchart, timedName } from './FlowchartPage';
import { emitWorkspaceChange, subscribeWorkspaceChanges } from '../workspace/history';
import { recallAttributes } from '../workspace/attributeSetting';
import { recallSetting } from '../workspace/recallSetting';

const aesGcm: Concept = concept(1, 'AES-GCM', 'Authenticated encryption mode.');
const nonce: Concept = concept(2, 'Nonce', '');
const relationship: Relationship = {
  id: 100,
  source_concept_id: 1,
  target_concept_id: 2,
  relationship_type: 'USES',
  description: '',
  mastery_score: 0,
  confidence: 0.3,
  created_at: '',
  updated_at: '',
  last_reviewed_at: null,
  next_review_at: null,
  review_interval_days: 1,
  source_name: 'AES-GCM',
  target_name: 'Nonce',
};

const entries: KnowledgeEntry[] = [
  { id: 1, parent_id: null, name: 'Security', entry_type: 'folder', concept_id: null, sort_order: 0 },
  { id: 2, parent_id: 1, name: 'Gmail E2EE', entry_type: 'folder', concept_id: null, sort_order: 0 },
  { id: 3, parent_id: null, name: 'Empty folder', entry_type: 'folder', concept_id: null, sort_order: 1 },
  { id: 4, parent_id: 2, name: 'AES-GCM', entry_type: 'concept', concept_id: 1, sort_order: 0 },
];

const flowcharts: Flowchart[] = [
  flowchart(1, 'Gmail Encryption System', 2, 0),
  flowchart(2, 'Encryption Process', 2, 1),
  flowchart(3, 'Loose notes', null, 0),
];

const project = detail(flowcharts[0], [
  node(10, 1, 'Write message', 'start'),
  node(11, 1, 'Encrypt message', 'subprocess', {
    description: "Encrypts the user's plaintext locally before Gmail receives the message.",
    concept_id: 1,
    concept_name: 'AES-GCM',
    child_flowchart_id: 2,
    child_flowchart_name: 'Encryption Process',
  }),
  node(12, 1, 'Valid?', 'decision'),
  node(13, 1, 'Send', 'end'),
]);
const encryption = detail(flowcharts[1], [node(20, 2, 'Generate nonce', 'process'), node(21, 2, 'AES-GCM encrypt', 'process')]);

function concept(id: number, name: string, description: string): Concept {
  const blocks = description ? [{ id: `d${id}`, text: description, depth: 0, collapsed: false }] : [];
  return { id, name, description, concept_type: 'mechanism', mastery_score: 0, confidence: 0.3, created_at: '', updated_at: '', last_reviewed_at: null, next_review_at: null, review_interval_days: 1, blocks };
}

function flowchart(id: number, name: string, folderId: number | null, usedBy: number): Flowchart {
  return { id, name, description: '', folder_id: folderId, sort_order: 0, node_count: 0, edge_count: 0, used_by_count: usedBy, created_at: '', updated_at: '' };
}

function node(id: number, flowchartId: number, label: string, type: FlowNode['node_type'], extra: Partial<FlowNode> = {}): FlowNode {
  return { id, flowchart_id: flowchartId, concept_id: null, concept_name: null, concept_description: null, label, description: '', node_type: type, child_flowchart_id: null, child_flowchart_name: null, x: null, y: null, ...extra };
}

function detail(chart: Flowchart, nodes: FlowNode[]): FlowchartDetail {
  const edges = nodes.slice(1).map((target, index) => ({
    id: chart.id * 100 + index,
    flowchart_id: chart.id,
    source_node_id: nodes[index].id,
    target_node_id: target.id,
    edge_type: 'normal' as const,
    label: null,
    description: null,
  }));
  return { flowchart: { ...chart, node_count: nodes.length, edge_count: edges.length }, nodes, edges };
}

const canvas = () => screen.getByTestId('mock-canvas');
const breadcrumb = () => screen.getByTestId('flow-breadcrumb');
const openPage = async (overrides: Partial<Parameters<typeof FlowchartPage>[0]> = {}) => {
  render(<FlowchartPage entries={entries} {...overrides} />);
  await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));
};

/** Files at its top level, then into each folder named: it lists one folder at a time. */
const inFiles = (...folders: string[]) => {
  const tab = screen.getByRole('tab', { name: /Files/ });
  fireEvent.click(tab);
  fireEvent.click(tab);
  for (const name of folders) fireEvent.click(within(screen.getByTestId('flow-navigator')).getByRole('button', { name }));
};

describe('timedName', () => {
  it('names a note by its date and 24-hour time', () => {
    expect(timedName(new Date(2026, 10, 4, 19, 36))).toBe('11/4/2026 19:36');
    expect(timedName(new Date(2026, 10, 4, 0, 5))).toBe('11/4/2026 00:05');
    expect(timedName(new Date(2026, 10, 4, 12, 0))).toBe('11/4/2026 12:00');
  });
});

describe('FlowchartPage: hierarchical flowchart workspace', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    localStorage.removeItem('semanticStudy.sidebarView'); // a Journal/Files choice made in one test shouldn't carry over
    // Most tests drive the step card's full controls, so they start with More open (its default is closed).
    localStorage.setItem('semanticStudy.stepMore', 'open');
    vi.clearAllMocks();
    canvasRenders.count = 0;
    vi.mocked(api.flowcharts).mockResolvedValue(flowcharts);
    vi.mocked(api.concepts).mockResolvedValue([aesGcm, nonce]);
    vi.mocked(api.relationships).mockResolvedValue([relationship]);
    vi.mocked(api.notes).mockResolvedValue([]);
    vi.mocked(api.vaults).mockResolvedValue([{ id: 1, name: 'My vault', sort_order: 0 }]);
    vi.mocked(api.conceptMentions).mockImplementation(async (id: number) => ({ concept_id: id, notes: [], steps: [] }));
    vi.mocked(api.origin).mockResolvedValue(null);
    vi.mocked(api.flowchart).mockImplementation(async (id: number) => (id === 1 ? project : encryption));
    vi.mocked(api.updateFlowNode).mockImplementation(async (id: number, patch) => ({ ...(project.nodes.find((item) => item.id === id) ?? project.nodes[0]), id, ...patch }) as FlowNode);
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  describe('opening a project', () => {
    it('opens the first top-level flowchart, not a detail flowchart', async () => {
      await openPage();
      expect(canvas()).toHaveAttribute('data-node-count', '4');
      expect(breadcrumb()).toBeEmptyDOMElement();
      expect(pickInitialFlowchart(flowcharts, null)?.id).toBe(1);
      expect(pickInitialFlowchart([flowcharts[1], flowcharts[2]], null)?.id).toBe(3); // skips detail flowcharts
      expect(pickInitialFlowchart(flowcharts, 2)?.id).toBe(2); // an explicit request wins
      expect(pickInitialFlowchart([], null)).toBeNull();
    });

    it('offers to create the first flowchart when there are none', async () => {
      vi.mocked(api.flowcharts).mockResolvedValue([]);
      render(<FlowchartPage entries={entries} />);
      expect(await screen.findByRole('button', { name: /Create your first flowchart/ })).toBeInTheDocument();
      expect(screen.queryByTestId('mock-canvas')).not.toBeInTheDocument();
    });
  });

  describe('progressive disclosure', () => {
    it('is quiet by default: no inspector, no per-edge or layout controls, just two toolbar actions', async () => {
      await openPage();
      expect(screen.queryByTestId('flow-inspector')).not.toBeInTheDocument();
      expect(screen.queryByTestId('flow-concept-card')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Step description')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Back to parent flowchart' })).not.toBeInTheDocument(); // top level: nothing to go back to
      const toolbar = within(breadcrumb().parentElement!.querySelector('.flow-toolbar') as HTMLElement).getAllByRole('button');
      expect(toolbar.map((button) => button.textContent?.trim())).toEqual(['Add step', 'Reorganize']);
    });

    it('shows step controls only for the selected step, and edge controls only for a selected edge', async () => {
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      const inspector = await screen.findByTestId('flow-inspector');
      expect(within(inspector).getByLabelText('Step description')).toHaveValue("Encrypts the user's plaintext locally before Gmail receives the message.");
      expect(within(inspector).getByLabelText('Node type')).toBeInTheDocument();

      fireEvent.click(within(canvas()).getByRole('button', { name: 'edge 100' }));
      await waitFor(() => expect(screen.getByRole('complementary', { name: 'Connection inspector' })).toBeInTheDocument());
      expect(screen.queryByLabelText('Step description')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Edge type')).toBeInTheDocument();
      expect(screen.getByLabelText('Edge label')).toBeInTheDocument();

      fireEvent.click(within(canvas()).getByRole('button', { name: 'background' }));
      await waitFor(() => expect(screen.queryByTestId('flow-inspector')).not.toBeInTheDocument());
    });

    it("keeps a concept's global semantic relationships inside the inspector, collapsed and off the canvas", async () => {
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      const inspector = await screen.findByTestId('flow-inspector');
      const details = within(inspector).getByText(/Semantic relationships \(1\)/).closest('details') as HTMLDetailsElement;
      expect(details.open).toBe(false); // collapsed until asked for
      expect(details).toHaveTextContent('AES-GCM USES Nonce');
      expect(details).toHaveTextContent('not drawn on the flowchart');
      expect(canvas()).toHaveAttribute('data-edge-count', '3'); // only the flow edges reach the canvas
    });
  });

  describe('navigation is filesystem-style and never a graph', () => {
    it('renames a shared concept and moves its selected file through the workspace API', async () => {
      vi.mocked(api.renameConcept).mockResolvedValue({ ...aesGcm, name: 'Renamed concept' });
      vi.mocked(api.moveConcept).mockResolvedValue({ ...entries[3], parent_id: null });
      await openPage();
      fireEvent.contextMenu(screen.getByRole('button', { name: 'AES-GCM' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Renamed concept' } });
      fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
      await waitFor(() => expect(api.renameConcept).toHaveBeenCalledWith(1, 'Renamed concept'));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      fireEvent.contextMenu(screen.getByRole('button', { name: 'AES-GCM' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
      fireEvent.change(screen.getByRole('combobox', { name: 'Destination folder' }), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
      await waitFor(() => expect(api.moveConcept).toHaveBeenCalledWith(1, { folder_id: null, entry_id: 4 }));
      expect(canvas()).toHaveAttribute('data-flowchart-id', '1');
      expect(canvas()).toHaveAttribute('data-node-count', '4');
    });

    it('Del moves the open concept page to Trash, and the page closes once it is gone', async () => {
      vi.mocked(api.trashConcept).mockResolvedValue(undefined);
      const notices: (string | null | undefined)[] = [];
      const stop = subscribeWorkspaceChanges((change) => { if (change.notice) notices.push(change.notice); });
      render(<FlowchartPage entries={entries} searchTarget={{ conceptId: 2, requestId: 1 }} />);
      expect(within(await screen.findByTestId('concept-page')).getByRole('textbox', { name: 'Concept name' })).toHaveValue('Nonce');
      (document.activeElement as HTMLElement | null)?.blur();
      fireEvent.keyDown(document.body, { key: 'Delete' });
      await waitFor(() => expect(api.trashConcept).toHaveBeenCalledWith(2));
      await waitFor(() => expect(notices).toContain('Moved “Nonce” to Trash · Ctrl+Z to undo'));
      stop();
      vi.mocked(api.concepts).mockResolvedValue([aesGcm]);
      vi.mocked(api.relationships).mockResolvedValue([]);
      await act(async () => emitWorkspaceChange({ changes: { entries: true, flowcharts: false, diagram_ids: [], concepts: true } }));
      expect(screen.queryByTestId('concept-page')).not.toBeInTheDocument();
    });

    it('Del in a text field types as usual, and a selected step is deleted rather than the flowchart', async () => {
      vi.mocked(api.deleteFlowchart).mockResolvedValue(undefined);
      await openPage();
      const search = document.createElement('input');
      document.body.appendChild(search);
      fireEvent.keyDown(search, { key: 'Delete' });
      search.remove();
      expect(api.deleteFlowchart).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: 'Delete' });
      await waitFor(() => expect(api.deleteFlowchart).toHaveBeenCalledWith(1));
    });

    it('lists folders that hold flowcharts, without tags on detailed flowcharts or a separate concept list', async () => {
      await openPage();
      const navigator = screen.getByTestId('flow-navigator');
      expect(within(navigator).getByRole('heading', { name: 'Gmail E2EE' })).toBeInTheDocument(); // the open flowchart's folder
      expect(within(navigator).getByRole('button', { name: /Encryption Process/ })).not.toHaveTextContent('detail');
      inFiles();
      expect(within(navigator).getByText('Security')).toBeInTheDocument();
      expect(within(navigator).queryByText('Gmail E2EE')).not.toBeInTheDocument(); // inside Security
      expect(within(navigator).getByText('Empty folder')).toBeInTheDocument(); // persisted folders always show, even empty
      expect(within(navigator).getByText('Inbox')).toBeInTheDocument();
      // Concepts show only as concept files in folders: there is no separate list of every concept.
      expect(within(navigator).queryByText('Nonce')).not.toBeInTheDocument();
      expect(within(navigator).queryByRole('button', { name: /^Concepts/ })).not.toBeInTheDocument();
    });

    it('builds the folder tree from the knowledge entries, including a folder that holds nothing yet', () => {
      const tree = buildFolderTree(entries, flowcharts);
      expect(tree.folders.map((item) => item.entry.name)).toEqual(['Security', 'Empty folder']);
      expect(tree.folders[0].children[0].entry.name).toBe('Gmail E2EE');
      expect(tree.folders[0].children[0].flowcharts.map((item) => item.name)).toEqual(['Gmail Encryption System', 'Encryption Process']);
      expect(tree.folders[1].children).toEqual([]);
      expect(tree.folders[1].flowcharts).toEqual([]);
      expect(tree.unfiled.map((item) => item.name)).toEqual(['Loose notes']);
    });

    it('opening folders and going back never re-renders the graph or reloads it', async () => {
      await openPage();
      const rendersBefore = canvasRenders.count;
      const loadsBefore = vi.mocked(api.flowchart).mock.calls.length;

      const navigator = screen.getByTestId('flow-navigator');
      fireEvent.click(within(navigator).getByRole('button', { name: 'Back to Security' }));
      fireEvent.click(within(navigator).getByRole('button', { name: 'Gmail E2EE' }));

      expect(canvasRenders.count).toBe(rendersBefore);
      fireEvent.keyDown(window, { key: 'b', ctrlKey: true }); // nor does hiding the sidebar reload it
      fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
      expect(vi.mocked(api.flowchart).mock.calls.length).toBe(loadsBefore);
    });

    it('loads the concept list without pages, and fetches a page when it opens', async () => {
      vi.mocked(api.concepts).mockResolvedValue([{ ...aesGcm, blocks: null }, { ...nonce, blocks: null }]);
      vi.mocked(api.concept).mockResolvedValue({ ...aesGcm, blocks: [{ id: 'p', text: 'Fetched page line', depth: 0, collapsed: false }] });
      await openPage();
      expect(api.concepts).toHaveBeenCalledWith({ pages: false });
      fireEvent.click(within(screen.getByRole('treeitem', { name: 'AES-GCM' })).getByRole('button', { name: 'AES-GCM' }));
      expect(await within(await screen.findByTestId('concept-page')).findByText('Fetched page line')).toBeInTheDocument();
      expect(api.concept).toHaveBeenCalledWith(1);
    });

    it('opens a concept page from its concept file, in place of the canvas', async () => {
      await openPage();
      fireEvent.click(within(screen.getByRole('treeitem', { name: 'AES-GCM' })).getByRole('button', { name: 'AES-GCM' }));

      const page = await screen.findByTestId('concept-page');
      expect(within(page).getByRole('textbox', { name: 'Concept name' })).toHaveValue('AES-GCM');
      expect(page).toHaveTextContent('Authenticated encryption mode.');
      expect(page).not.toHaveTextContent(/mechanism$/i); // the app doesn't say what kind of thing it is
      expect(within(page).queryByRole('combobox', { name: 'Concept type' })).not.toBeInTheDocument();
      expect(page).not.toHaveTextContent(/^Concept/); // no "Concept" label above the name
      expect(screen.queryByTestId('mock-canvas')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Add step/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /concept explorer/i })).not.toBeInTheDocument();

      // Opening a flowchart closes the page; the concept file opens it again.
      fireEvent.click(screen.getByRole('button', { name: /^Gmail Encryption System/ }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));
      fireEvent.click(within(screen.getByRole('treeitem', { name: 'AES-GCM' })).getByRole('button', { name: 'AES-GCM' }));
      expect(await screen.findByTestId('concept-page')).toHaveTextContent('Authenticated encryption mode.');
    });

    it('shows other concepts\' relationships to it on the page and previews linked concepts', async () => {
      vi.mocked(api.concepts).mockResolvedValue([aesGcm, { ...nonce, blocks: [{ id: 'n', text: 'Used once with [[c:1]]', depth: 0, collapsed: false }] }]);
      render(<FlowchartPage entries={entries} searchTarget={{ conceptId: 2, requestId: 1 }} />);
      const page = await screen.findByTestId('concept-page');
      expect(within(page).getByRole('region', { name: 'Related from other concepts' })).toHaveTextContent('AES-GCM uses Nonce');

      fireEvent.click(within(page).getByRole('button', { name: 'AES-GCM' }));
      const card = await screen.findByTestId('flow-concept-card');
      expect(card).toHaveTextContent('Authenticated encryption mode.');
      fireEvent.click(within(card).getByRole('button', { name: /Open concept page/ }));
      await waitFor(() => expect(within(screen.getByTestId('concept-page')).getByRole('textbox', { name: 'Concept name' })).toHaveValue('AES-GCM'));
      expect(screen.queryByTestId('flow-concept-card')).not.toBeInTheDocument();
    });

    it('shows what a concept is when the pointer rests on it in the text, and only then', async () => {
      vi.mocked(api.concepts).mockResolvedValue([{ ...aesGcm, attributes: [{ label: 'watch out', value: 'never reuse a nonce' }, { label: 'uses', value: '[[c:2]]' }] }, { ...nonce, blocks: [{ id: 'n', text: 'Used once with [[c:1]]', depth: 0, collapsed: false }] }]);
      render(<FlowchartPage entries={entries} searchTarget={{ conceptId: 2, requestId: 1 }} />);
      const link = within(await screen.findByTestId('concept-page')).getByRole('button', { name: 'AES-GCM' });
      fireEvent.pointerOver(link);
      fireEvent.pointerOver(document.body); // only passing over it
      await new Promise((resolve) => setTimeout(resolve, HOVER_MS + 60));
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

      fireEvent.pointerOver(link);
      const info = await screen.findByRole('tooltip');
      expect(info.querySelector('.concept-hover-name')).toHaveTextContent(/^AES-GCM$/);
      expect(info).toHaveTextContent('Authenticated encryption mode.');
      expect(within(info).getByText('watch out').parentElement).toHaveTextContent('watch out never reuse a nonce');
      expect(info).toHaveTextContent('AES-GCM uses Nonce');
      expect(within(info).queryByRole('button')).not.toBeInTheDocument();
      fireEvent.pointerOver(document.body);
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

      fireEvent.pointerOver(link);
      await screen.findByRole('tooltip');
      fireEvent.pointerDown(link);
      fireEvent.click(link); // its card says the same and more
      expect(await screen.findByTestId('flow-concept-card')).toBeInTheDocument();
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });

    it('does not expose a knowledge browser button or hidden keyboard target', async () => {
      await openPage();
      expect(screen.queryByRole('button', { name: 'Knowledge browser', hidden: true })).not.toBeInTheDocument();
    });
  });

  describe('sidebar right-click creation', () => {
    it('right-clicking the root area shows New folder (flowcharts are written on concept pages), and no centered modal ever appears', async () => {
      await openPage();
      const navigator = screen.getByTestId('flow-navigator');
      fireEvent.contextMenu(within(navigator).getByTestId('flow-nav-scroll'));
      const menu = await screen.findByRole('menu');
      expect(within(menu).getByRole('menuitem', { name: 'New folder' })).toBeInTheDocument();
      expect(within(menu).queryByRole('menuitem', { name: 'New flowchart' })).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('right-clicking a flowchart retains Add step alongside organization actions', async () => {
      await openPage();
      const navigator = screen.getByTestId('flow-navigator');
      fireEvent.contextMenu(within(navigator).getByRole('button', { name: /Gmail Encryption System/ }));
      const menu = await screen.findByRole('menu');
      expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Add step', 'Rename', 'Move to…', 'Move to Trash']);
      expect(within(menu).getByRole('menuitem', { name: 'Add step' })).toBeInTheDocument();
    });

    it('Add step on the currently open flowchart creates the node immediately and enters inline edit — no form, no inspector yet', async () => {
      const created = node(30, 1, 'New step', 'process');
      vi.mocked(api.createFlowNode).mockResolvedValue(created);
      vi.mocked(api.flowchart).mockImplementation(async (id: number) => (id === 1 ? detail(flowcharts[0], [...project.nodes, created]) : encryption));
      await openPage(); // opens flowchart 1
      const navigator = screen.getByTestId('flow-navigator');

      fireEvent.contextMenu(within(navigator).getByRole('button', { name: /Gmail Encryption System/ }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Add step' }));

      await waitFor(() => expect(api.createFlowNode).toHaveBeenCalledWith(1, { label: 'New step' }));
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: /^New (folder|flowchart)$/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => expect(canvas()).toHaveAttribute('data-editing', '30')); // inline-editing on the canvas, not the form
      expect(screen.queryByTestId('flow-inspector')).not.toBeInTheDocument();
    });

    it('Add step on a flowchart that is NOT open navigates to it (like left-clicking it already does), with the new step selected and inline-editing', async () => {
      const created = node(40, 2, 'New step', 'process');
      vi.mocked(api.createFlowNode).mockResolvedValue(created);
      // Once the step is created, a fresh GET of flowchart 2 must include it — like the real backend would.
      vi.mocked(api.flowchart).mockImplementation(async (id: number) =>
        id === 1 ? project : id === 2 ? detail(flowcharts[1], [...encryption.nodes, created]) : encryption,
      );
      await openPage(); // opens flowchart 1; flowchart 2 ("Encryption Process") is not open
      const navigator = screen.getByTestId('flow-navigator');

      fireEvent.contextMenu(within(navigator).getByRole('button', { name: /Encryption Process/ }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Add step' }));

      await waitFor(() => expect(api.createFlowNode).toHaveBeenCalledWith(2, { label: 'New step' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '2')); // navigated, same as a left-click would
      expect(breadcrumb()).toBeEmptyDOMElement();
      expect(canvas()).toHaveAttribute('data-editing', '40');
      expect(screen.queryByTestId('flow-inspector')).not.toBeInTheDocument();
    });

    it('draws a flowchart written on a concept page in a box there, keeps it out of Files, and opens it read-only', async () => {
      const line = (id: string, text: string, depth = 0) => ({ id, text, depth, collapsed: false, style: 'text' as const });
      const written = { ...flowchart(9, 'How it encrypts', 2, 0), concept_id: 1, source_block_id: 'f' };
      const steps = detail(written, [node(90, 9, 'Make a nonce', 'start', { source_block_id: 'a' }), node(91, 9, 'Encrypt and tag', 'end', { source_block_id: 'b' })]);
      vi.mocked(api.flowcharts).mockResolvedValue([...flowcharts, written]);
      vi.mocked(api.flowchart).mockImplementation(async (id: number) => (id === 9 ? steps : id === 1 ? project : encryption));
      vi.mocked(api.concepts).mockResolvedValue([{ ...aesGcm, blocks: null }, { ...nonce, blocks: null }]);
      vi.mocked(api.concept).mockResolvedValue({ ...aesGcm, blocks: [line('s', 'Authenticated encryption mode.'), line('f', 'flowchart:: How it encrypts'), line('a', 'Make a nonce', 1), line('b', 'Encrypt and tag', 1)] });
      await openPage();
      expect(screen.queryByRole('button', { name: /^How it encrypts/ })).not.toBeInTheDocument(); // reached through its concept only

      fireEvent.click(within(screen.getByRole('treeitem', { name: 'AES-GCM' })).getByRole('button', { name: 'AES-GCM' }));
      const page = await screen.findByTestId('concept-page');
      const box = await within(page).findByTestId('flowchart-box');
      expect(await within(box).findByTestId('mock-canvas')).toHaveAttribute('data-flowchart-id', '9');
      // The /flowchart line stays; the step lines are drawn as the flowchart instead of shown as text.
      expect(within(page).getAllByTestId('note-block').map((row) => row.textContent)).toEqual(['Authenticated encryption mode.', 'flowchartHow it encrypts']);

      fireEvent.click(within(box).getByRole('button', { name: 'Make a nonce' })); // a step opens its line
      expect(within(page).getByRole('textbox', { name: 'Bullet text' })).toHaveValue('Make a nonce');
      expect(within(page).getAllByTestId('note-block')).toHaveLength(4);

      // While its lines are being edited the drawing sits below them.
      const below = await within(page).findByTestId('flowchart-box');
      expect(within(page).getAllByTestId('note-block').at(-1)?.nextElementSibling).toBe(below);
      fireEvent.click(await within(below).findByRole('button', { name: 'Open' }));
      expect(await screen.findByRole('button', { name: 'Edit in AES-GCM' })).toBeInTheDocument();
      expect(screen.queryByTestId('concept-page')).not.toBeInTheDocument();
      expect(canvas()).toHaveAttribute('data-flowchart-id', '9');
      expect(screen.queryByRole('button', { name: /Add step/ })).not.toBeInTheDocument(); // changed only through its text
      // Del doesn't trash it on its own: its text would only build it again.
      const changes = vi.fn();
      const unsubscribe = subscribeWorkspaceChanges(changes);
      fireEvent.keyDown(document.body, { key: 'Delete' });
      unsubscribe();
      expect(api.deleteFlowchart).not.toHaveBeenCalled();
      expect(changes).toHaveBeenCalledWith(expect.objectContaining({ notice: 'This flowchart is written in “AES-GCM”. Delete its lines there to remove it.' }));

      // Opened again, the page is fetched again: lines may have been added to it since.
      vi.mocked(api.concept).mockClear();
      vi.mocked(api.concept).mockResolvedValue({ ...aesGcm, blocks: [line('s', 'Authenticated encryption mode.'), line('n', 'Added from the Journal')] });
      fireEvent.click(screen.getByRole('button', { name: 'Edit in AES-GCM' }));
      expect(await screen.findByText('Added from the Journal')).toBeInTheDocument();
      expect(api.concept).toHaveBeenCalledTimes(1);
      expect(await screen.findByTestId('concept-page')).toBeInTheDocument();
    });

    it('closes the context menu after a selection and on outside click, without breaking normal left-click navigation', async () => {
      await openPage();
      const navigator = screen.getByTestId('flow-navigator');
      inFiles('Security');

      fireEvent.contextMenu(within(navigator).getByRole('button', { name: /Gmail E2EE/ }));
      await screen.findByRole('menu');
      fireEvent.mouseDown(document.body);
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

      fireEvent.contextMenu(within(navigator).getByRole('button', { name: /Gmail E2EE/ }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'New folder' }));
      await within(navigator).findByRole('group', { name: 'New folder' });
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument()); // closes right after selection

      fireEvent.click(within(navigator).getByRole('button', { name: /Encryption Process/ }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '2'));
    });
  });

  describe('sidebar drag-and-drop organization', () => {
    const transfer = () => ({ effectAllowed: 'none', dropEffect: 'none', setData: vi.fn(), getData: vi.fn() });
    const nav = () => screen.getByTestId('flow-navigator');
    const row = (name: RegExp) => within(nav()).getByRole('button', { name });
    const dragAndDrop = (source: HTMLElement, target: HTMLElement) => {
      fireEvent.dragStart(source, { dataTransfer: transfer() });
      fireEvent.dragOver(target, { dataTransfer: transfer() });
      fireEvent.drop(target, { dataTransfer: transfer() });
      fireEvent.dragEnd(source);
    };
    const missing = (name: RegExp) => expect(within(nav()).queryByRole('button', { name })).not.toBeInTheDocument();

    /** The app owns the folder list; this stands in for it so folder moves (and rollbacks) are visible. */
    function PageWithEntries() {
      const [list, setList] = useState(entries);
      return (
        <FlowchartPage
          entries={list}
          onEntriesChanged={(changed) => setList((current) => current.map((entry) => changed.find((item) => item.id === entry.id) ?? entry))}
        />
      );
    }

    it('moves a flowchart into a folder through the backend, without touching the open flowchart, its selection or the canvas', async () => {
      vi.mocked(api.moveFlowchart).mockResolvedValue([{ ...flowcharts[2], folder_id: 3, sort_order: 0 }]);
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      await screen.findByTestId('flow-inspector');
      const loads = vi.mocked(api.flowchart).mock.calls.length;
      const lists = vi.mocked(api.flowcharts).mock.calls.length;
      inFiles();
      expect(within(nav()).getByText('Inbox')).toBeInTheDocument();

      dragAndDrop(row(/Loose notes/), row(/Empty folder/));

      expect(api.moveFlowchart).toHaveBeenCalledWith(3, { folder_id: 3, position: null });
      await waitFor(() => expect(row(/Empty folder/)).toHaveAttribute('draggable', 'true')); // the save has settled
      expect(within(nav()).queryByText('Inbox')).not.toBeInTheDocument(); // it now lives in "Empty folder"
      missing(/Loose notes/);
      inFiles('Empty folder');
      expect(within(nav()).getAllByRole('button', { name: /Loose notes/ })).toHaveLength(1); // moved, not duplicated

      expect(canvas()).toHaveAttribute('data-flowchart-id', '1');
      expect(canvas()).toHaveAttribute('data-selected', '11');
      expect(screen.getByTestId('flow-inspector')).toBeInTheDocument();
      expect(vi.mocked(api.flowchart).mock.calls.length).toBe(loads); // no reload of the graph
      expect(vi.mocked(api.flowcharts).mock.calls.length).toBe(lists); // no reload of the list
      expect(screen.queryByText(/Could not/)).not.toBeInTheDocument();
    });

    it('moves the open flowchart to the root and keeps it open', async () => {
      vi.mocked(api.moveFlowchart).mockResolvedValue([{ ...flowcharts[2], sort_order: 0 }, { ...flowcharts[0], folder_id: null, sort_order: 1 }]);
      await openPage();
      const loads = vi.mocked(api.flowchart).mock.calls.length;

      fireEvent.dragStart(row(/Gmail Encryption System/), { dataTransfer: transfer() });
      const root = within(nav()).getByTestId('flow-nav-root-drop');
      fireEvent.dragOver(root, { dataTransfer: transfer() });
      fireEvent.drop(root, { dataTransfer: transfer() });

      expect(api.moveFlowchart).toHaveBeenCalledWith(1, { folder_id: null, position: null });
      await waitFor(() => expect(row(/Encryption Process/)).toHaveAttribute('draggable', 'true'));
      missing(/Gmail Encryption System/); // gone from its folder, which is still the one shown
      inFiles();
      expect(row(/Gmail Encryption System/)).toHaveClass('flow-nav-active');
      expect(canvas()).toHaveAttribute('data-flowchart-id', '1');
      expect(breadcrumb()).toBeEmptyDOMElement();
      expect(vi.mocked(api.flowchart).mock.calls.length).toBe(loads);
    });

    it('shows the move at once, pauses dragging while it saves, and puts the flowchart back if the backend refuses', async () => {
      let reject: (error: Error) => void = () => undefined;
      vi.mocked(api.moveFlowchart).mockReturnValue(new Promise((_resolve, fail) => (reject = fail)));
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      inFiles();

      dragAndDrop(row(/Loose notes/), row(/Empty folder/));

      await waitFor(() => expect(within(nav()).queryByText('Inbox')).not.toBeInTheDocument()); // optimistic
      expect(row(/Security/)).toHaveAttribute('draggable', 'false');
      dragAndDrop(row(/Security/), row(/Empty folder/)); // ignored: a move is already in flight
      expect(api.moveKnowledgeEntry).not.toHaveBeenCalled();
      expect(api.moveFlowchart).toHaveBeenCalledTimes(1);

      reject(new Error('folder_id does not exist'));

      expect(await screen.findByText('folder_id does not exist')).toBeInTheDocument();
      expect(within(nav()).getByText('Inbox')).toBeInTheDocument(); // back where it was
      expect(within(nav()).getAllByRole('button', { name: /Loose notes/ })).toHaveLength(1);
      expect(row(/Loose notes/)).toHaveAttribute('draggable', 'true'); // usable again without a refresh
      expect(canvas()).toHaveAttribute('data-flowchart-id', '1');
      expect(canvas()).toHaveAttribute('data-selected', '11');
    });

    it('moves a folder under another folder through the backend and keeps the rest of the tree', async () => {
      vi.mocked(api.moveKnowledgeEntry).mockResolvedValue([
        { ...entries[1], sort_order: 0 },
        { ...entries[2], parent_id: 1, sort_order: 1 },
      ]);
      render(<PageWithEntries />);
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));
      const loads = vi.mocked(api.flowchart).mock.calls.length;
      inFiles();

      dragAndDrop(row(/Empty folder/), row(/Security/));

      expect(api.moveKnowledgeEntry).toHaveBeenCalledWith(3, { parent_id: 1, position: null });
      await waitFor(() => expect(row(/Security/)).toHaveAttribute('draggable', 'true'));
      missing(/Empty folder/);
      inFiles('Security'); // it's in there now, next to what was
      expect(row(/Empty folder/)).toBeInTheDocument();
      fireEvent.click(row(/Gmail E2EE/));
      expect(row(/Encryption Process/)).toBeInTheDocument();
      expect(canvas()).toHaveAttribute('data-flowchart-id', '1');
      expect(vi.mocked(api.flowchart).mock.calls.length).toBe(loads);
    });

    it('moves a nested folder to the root', async () => {
      vi.mocked(api.moveKnowledgeEntry).mockResolvedValue([entries[0], entries[2], { ...entries[1], parent_id: null, sort_order: 2 }]);
      render(<PageWithEntries />);
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));

      inFiles('Security');
      dragAndDrop(row(/Gmail E2EE/), row(/Back to Files/));

      expect(api.moveKnowledgeEntry).toHaveBeenCalledWith(2, { parent_id: null, position: null });
      await waitFor(() => missing(/Gmail E2EE/));
      inFiles('Gmail E2EE');
      expect(row(/Gmail Encryption System/)).toBeInTheDocument(); // its flowcharts came along
    });

    it('puts a folder back when the backend refuses the move, and reports why', async () => {
      vi.mocked(api.moveKnowledgeEntry).mockRejectedValue(new Error('A folder cannot be moved into one of its own subfolders'));
      render(<PageWithEntries />);
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));

      inFiles();
      dragAndDrop(row(/Empty folder/), row(/Security/));

      expect(await screen.findByText('A folder cannot be moved into one of its own subfolders')).toBeInTheDocument();
      expect(within(nav()).getAllByRole('button', { name: /Empty folder/ })).toHaveLength(1);
      expect(row(/Empty folder/)).toHaveAttribute('draggable', 'true');
    });

    it('never calls the backend for a drop the sidebar already knows is invalid', async () => {
      render(<PageWithEntries />);
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));

      inFiles();
      dragAndDrop(row(/Security/), row(/Security/)); // onto itself
      dragAndDrop(row(/Security/), row(/Loose notes/)); // onto a flowchart

      expect(api.moveKnowledgeEntry).not.toHaveBeenCalled();
      expect(api.moveFlowchart).not.toHaveBeenCalled();
      expect(row(/Security/)).toBeInTheDocument();
    });
  });

  describe('child flowcharts', () => {
    it('opens an existing detailed flowchart with a breadcrumb, then returns to the parent and its selection', async () => {
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Open detailed flowchart' }));

      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '2'));
      expect(api.createFlowchart).not.toHaveBeenCalled();
      expect(canvas()).toHaveAttribute('data-node-count', '2'); // a clean independent graph
      expect(within(canvas()).queryByRole('button', { name: 'Write message' })).not.toBeInTheDocument();
      expect(breadcrumb()).toHaveTextContent('Gmail Encryption System›Encryption Process');
      expect(canvas()).toHaveAttribute('data-selected', '');

      fireEvent.click(screen.getByRole('button', { name: 'Back to parent flowchart' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));
      expect(canvas()).toHaveAttribute('data-node-count', '4');
      expect(canvas()).toHaveAttribute('data-selected', '11'); // selection restored
      expect(breadcrumb()).not.toHaveTextContent('Encryption Process');
    });

    it('opens a detailed flowchart by double-clicking the node that has one', async () => {
      await openPage();
      fireEvent.doubleClick(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '2'));
      // A node without a detail flowchart does nothing on double-click.
      fireEvent.click(screen.getByRole('button', { name: 'Back to parent flowchart' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));
      fireEvent.doubleClick(within(canvas()).getByRole('button', { name: 'Valid?' }));
      expect(canvas()).toHaveAttribute('data-flowchart-id', '1');
    });

    it('creates an empty detailed flowchart for a step that has none, then opens it', async () => {
      const created = flowchart(7, 'Valid?', 2, 0);
      vi.mocked(api.createDetailedFlowchart).mockResolvedValue(created);
      vi.mocked(api.flowchart).mockImplementation(async (id: number) => (id === 1 ? project : id === 7 ? detail(created, []) : encryption));
      await openPage();

      fireEvent.click(within(canvas()).getByRole('button', { name: 'Valid?' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Create detailed flowchart' }));

      await waitFor(() => expect(api.createDetailedFlowchart).toHaveBeenCalledWith(12));
      expect(api.createFlowchart).not.toHaveBeenCalled();
      expect(api.updateFlowNode).not.toHaveBeenCalled();
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '7'));
      expect(canvas()).toHaveAttribute('data-node-count', '0');
      expect(breadcrumb()).toHaveTextContent('Gmail Encryption System›Valid?');
      expect(await screen.findByRole('button', { name: 'Add the first step' })).toBeInTheDocument();
    });

    it('navigates back through breadcrumb crumbs', async () => {
      await openPage();
      fireEvent.doubleClick(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '2'));
      fireEvent.click(within(breadcrumb()).getByRole('button', { name: 'Gmail Encryption System' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));
    });

    it('keeps view state in a store the app can share, and forgets a flowchart on Reorganize', async () => {
      const viewStates = createViewStateStore();
      const clear = vi.spyOn(viewStates, 'clear');
      vi.mocked(api.reorganizeFlowchart).mockResolvedValue(undefined);
      await openPage({ viewStates });

      fireEvent.click(screen.getByRole('button', { name: /Reorganize/ }));
      await waitFor(() => expect(api.reorganizeFlowchart).toHaveBeenCalledWith(1));
      expect(clear).toHaveBeenCalledWith(1);
      await waitFor(() => expect(canvas()).toHaveAttribute('data-revision', '1'));
    });
  });

  describe('manual editing', () => {
    it('saves a dragged node position without re-laying out the graph', async () => {
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'drag first' }));
      expect(api.updateFlowNode).toHaveBeenCalledWith(10, { x: 12, y: 34 });
      expect(canvas()).toHaveAttribute('data-revision', '0');
    });

    it('connects steps, defaulting decision branches to YES then NO', async () => {
      let edgeId = 900;
      vi.mocked(api.createFlowEdge).mockImplementation(async (_id, payload) => ({
        id: ++edgeId,
        flowchart_id: 1,
        source_node_id: payload.source_node_id,
        target_node_id: payload.target_node_id,
        edge_type: payload.edge_type ?? 'normal',
        label: payload.label ?? null,
        description: null,
      }));
      await openPage();

      fireEvent.click(within(canvas()).getByRole('button', { name: 'connect third to fourth' })); // Valid? -> Send
      await waitFor(() =>
        expect(api.createFlowEdge).toHaveBeenCalledWith(1, { source_node_id: 12, target_node_id: 13, edge_type: 'yes', label: 'YES' }),
      );
      await waitFor(() => expect(canvas()).toHaveAttribute('data-edge-count', '4'));
      fireEvent.click(within(canvas()).getByRole('button', { name: 'connect third to first' })); // Valid? -> Write message
      await waitFor(() =>
        expect(api.createFlowEdge).toHaveBeenLastCalledWith(1, { source_node_id: 12, target_node_id: 10, edge_type: 'no', label: 'NO' }),
      );
    });

    it('adding a step from the toolbar creates it immediately, selects it, and enters inline editing — no form, no inspector until renamed', async () => {
      const created = node(30, 1, 'New step', 'process');
      const renamed = { ...created, label: 'Choose toppings' };
      vi.mocked(api.createFlowNode).mockResolvedValue(created);
      // Once the step is created, a fresh GET of flowchart 1 must include it — like the real backend would.
      vi.mocked(api.flowchart).mockImplementation(async (id: number) => (id === 1 ? detail(flowcharts[0], [...project.nodes, created]) : encryption));
      await openPage();

      fireEvent.click(screen.getByRole('button', { name: /Add step/ }));

      await waitFor(() => expect(api.createFlowNode).toHaveBeenCalledWith(1, { label: 'New step' }));
      expect(screen.queryByRole('group', { name: /^New (folder|flowchart)$/ })).not.toBeInTheDocument(); // tree groups are navigation, not creation forms
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => expect(canvas()).toHaveAttribute('data-editing', '30'));
      expect(canvas()).toHaveAttribute('data-selected', '30');
      expect(screen.queryByTestId('flow-inspector')).not.toBeInTheDocument(); // inline edit first, not the form-based inspector

      // The node's inline label editor (rendered on the real canvas) saves via updateFlowNode; the mock canvas
      // exposes that same callback as a button, the same way it exposes drag/connect elsewhere in this file.
      vi.mocked(api.flowchart).mockImplementation(async (id: number) => (id === 1 ? detail(flowcharts[0], [...project.nodes, renamed]) : encryption));
      fireEvent.click(within(canvas()).getByRole('button', { name: 'save inline rename' }));

      await waitFor(() => expect(api.updateFlowNode).toHaveBeenCalledWith(30, { label: 'Choose toppings' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-editing', '')); // editing ends after save
      expect(canvas()).toHaveAttribute('data-selected', '30'); // stays selected

      const inspector = await screen.findByTestId('flow-inspector');
      expect(within(inspector).getByLabelText('Step name')).toHaveValue('Choose toppings'); // reflects the saved name, not stale
      expect(within(inspector).getByLabelText('Node type')).toBeInTheDocument();
      expect(within(inspector).getByLabelText('Linked concept')).toBeInTheDocument();
    });

    it('cancelling the inline edit (Escape) keeps "New step" and never calls updateFlowNode', async () => {
      const created = node(31, 1, 'New step', 'process');
      vi.mocked(api.createFlowNode).mockResolvedValue(created);
      vi.mocked(api.flowchart).mockImplementation(async (id: number) => (id === 1 ? detail(flowcharts[0], [...project.nodes, created]) : encryption));
      await openPage();

      fireEvent.click(screen.getByRole('button', { name: /Add step/ }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-editing', '31'));

      fireEvent.click(within(canvas()).getByRole('button', { name: 'cancel inline rename' }));

      expect(api.updateFlowNode).not.toHaveBeenCalled();
      await waitFor(() => expect(canvas()).toHaveAttribute('data-editing', ''));
      const inspector = await screen.findByTestId('flow-inspector');
      expect(within(inspector).getByLabelText('Step name')).toHaveValue('New step'); // reverted, not deleted or duplicated
      expect(canvas()).toHaveAttribute('data-node-count', String(project.nodes.length + 1)); // still exactly one new node
    });

    it('opens a compact card: name and description first, everything else under More', async () => {
      localStorage.removeItem('semanticStudy.stepMore');
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Valid?' })); // a one-off step: no concept, no detail
      const card = await screen.findByTestId('flow-inspector');
      expect(within(card).getByLabelText('Step name')).toHaveValue('Valid?');
      expect(within(card).getByLabelText('Step description')).toBeInTheDocument();
      expect(within(card).queryByLabelText('Node type')).not.toBeInTheDocument();
      expect(within(card).queryByRole('button', { name: /Delete step/ })).not.toBeInTheDocument();
      fireEvent.click(within(card).getByRole('button', { name: 'More' }));
      expect(within(card).getByLabelText('Node type')).toBeInTheDocument();
      expect(within(card).getByRole('button', { name: /Delete step/ })).toBeInTheDocument();
      expect(localStorage.getItem('semanticStudy.stepMore')).toBe('open'); // remembered for the next step

      // A linked step shows its concept; clicking it previews the concept.
      fireEvent.click(within(card).getByRole('button', { name: 'More' }));
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      const linked = await screen.findByTestId('flow-inspector');
      await waitFor(() => expect(within(linked).getByLabelText('Step name')).toHaveValue('Encrypt message'));
      fireEvent.click(within(linked).getByRole('button', { name: /AES-GCM/ }));
      expect(await screen.findByTestId('flow-concept-card')).toHaveTextContent('Authenticated encryption mode.');
    });

    it('links a concept to a step by typing part of its name', async () => {
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Valid?' }));
      const card = await screen.findByTestId('flow-inspector');
      const picker = within(card).getByRole('combobox', { name: 'Linked concept' });
      fireEvent.focus(picker);
      fireEvent.change(picker, { target: { value: 'non' } });
      expect(within(within(card).getByRole('listbox', { name: 'Linked concept' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Nonce', 'Create "non"']);
      fireEvent.keyDown(picker, { key: 'Enter' });
      await waitFor(() => expect(api.updateFlowNode).toHaveBeenCalledWith(12, { concept_id: 2 }));
    });

    it('edits a description without changing the graph shape, but re-reads the flowchart when the label changes', async () => {
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      const inspector = await screen.findByTestId('flow-inspector');
      const loads = vi.mocked(api.flowchart).mock.calls.length;

      // Fields save when you leave them; there is no Save button.
      fireEvent.change(within(inspector).getByLabelText('Step description'), { target: { value: 'New text' } });
      fireEvent.blur(within(inspector).getByLabelText('Step description'));
      await waitFor(() => expect(api.updateFlowNode).toHaveBeenCalledWith(11, { description: 'New text' }));
      expect(vi.mocked(api.flowchart).mock.calls.length).toBe(loads); // description only: no reload, no relayout
      await waitFor(() => expect(inspector).toHaveAttribute('aria-busy', 'false'));

      within(inspector).getByLabelText('Step name').focus();
      fireEvent.change(within(inspector).getByLabelText('Step name'), { target: { value: 'Encrypt the message' } });
      fireEvent.keyDown(within(inspector).getByLabelText('Step name'), { key: 'Enter' });
      await waitFor(() => expect(api.updateFlowNode).toHaveBeenCalledWith(11, { label: 'Encrypt the message' }));
      await waitFor(() => expect(vi.mocked(api.flowchart).mock.calls.length).toBeGreaterThan(loads));
    });

    it('changes a step type and edits an edge label / type', async () => {
      vi.mocked(api.updateFlowEdge).mockImplementation(async (id, patch) => ({ id, flowchart_id: 1, source_node_id: 10, target_node_id: 11, edge_type: 'normal', label: null, description: null, ...patch }) as any);
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Valid?' }));
      const inspector = await screen.findByTestId('flow-inspector');
      fireEvent.change(within(inspector).getByLabelText('Node type'), { target: { value: 'process' } });
      await waitFor(() => expect(api.updateFlowNode).toHaveBeenCalledWith(12, { node_type: 'process' }));

      fireEvent.click(within(canvas()).getByRole('button', { name: 'edge 100' }));
      const edgePanel = await screen.findByRole('complementary', { name: 'Connection inspector' });
      fireEvent.change(within(edgePanel).getByLabelText('Edge type'), { target: { value: 'failure' } });
      fireEvent.change(within(edgePanel).getByLabelText('Edge label'), { target: { value: 'FAIL' } });
      fireEvent.click(within(edgePanel).getByRole('button', { name: /Save/ }));
      await waitFor(() => expect(api.updateFlowEdge).toHaveBeenCalledWith(100, { edge_type: 'failure', label: 'FAIL' }));
    });

    it('moves a step and edge to Trash without asking for confirmation', async () => {
      vi.mocked(api.deleteFlowNode).mockResolvedValue(undefined);
      vi.mocked(api.deleteFlowEdge).mockResolvedValue(undefined);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      await openPage();

      fireEvent.click(within(canvas()).getByRole('button', { name: 'edge 100' }));
      fireEvent.click(await screen.findByRole('button', { name: /Delete/ }));
      await waitFor(() => expect(api.deleteFlowEdge).toHaveBeenCalledWith(100));

      fireEvent.click(within(canvas()).getByRole('button', { name: 'Send' }));
      fireEvent.click(await screen.findByRole('button', { name: /Delete step/ }));
      await waitFor(() => expect(api.deleteFlowNode).toHaveBeenCalledWith(13));
      expect(confirm).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('keeps the step and reports a failed Trash request without a confirmation', async () => {
      vi.mocked(api.deleteFlowNode).mockRejectedValueOnce(new Error('Could not move step to Trash'));
      await openPage();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Send' }));
      fireEvent.click(await screen.findByRole('button', { name: /Delete step/ }));
      expect(await screen.findByText('Could not move step to Trash')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Delete step/ })).toBeEnabled();
      expect(canvas()).toHaveAttribute('data-node-count', '4');
    });
  });

  describe('optional memory recall', () => {
    const recallState = (label: string) => within(canvas()).getByRole('button', { name: label }).getAttribute('data-recall');
    const banner = () => screen.getByTestId('recall-banner');

    beforeEach(() => {
      vi.mocked(api.recordViews).mockResolvedValue(undefined);
      // Only flowcharts the user added are in recall: Loose notes (badly due) and the open Gmail chart (fresh).
      vi.mocked(api.recallReviewList).mockResolvedValue([
        { flowchart_id: 3, name: 'Loose notes', need: 0.8, due: true, due_steps: 1, seen_steps: 1, total_steps: 1, last_seen_at: '2026-10-01T00:00:00Z', concepts: [{ id: 2, name: 'Nonce' }] },
        { flowchart_id: 1, name: 'Gmail Encryption System', need: 0.1, due: false, due_steps: 0, seen_steps: 4, total_steps: 4, last_seen_at: '2026-11-03T00:00:00Z', concepts: [] },
      ]);
      vi.mocked(api.recallConcepts).mockResolvedValue([]);
      vi.mocked(api.addToRecall).mockResolvedValue(undefined);
      vi.mocked(api.removeFromRecall).mockResolvedValue(undefined);
      vi.mocked(api.recallPlan).mockResolvedValue({ flowchart_id: 1, hidden_node_ids: [11, 12], nodes: [] });
      vi.mocked(api.recordRecallResult).mockImplementation(async (nodeId: number) => ({ node_id: nodeId, last_viewed_at: null, last_tested_at: null, review_interval_days: 3, knew_count: 0, missed_count: 0 }));
    });
    afterEach(() => { localStorage.clear(); recallSetting.reload(); });

    it('stays out of the way while the setting is off: no button, no dots, nothing logged', async () => {
      await openPage();
      expect(screen.queryByRole('button', { name: /Recall/ })).not.toBeInTheDocument();
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      await screen.findByTestId('flow-inspector');
      expect(api.recordViews).not.toHaveBeenCalled();
      expect(api.recallReviewList).not.toHaveBeenCalled();
      expect(document.querySelector('.flow-nav-recall')).toBeNull();
      inFiles();
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Loose notes' }));
      expect(screen.queryByRole('menuitem', { name: /recall/ })).not.toBeInTheDocument();
    });

    it('when on, tints only added flowcharts by need, logs viewed steps and recommends due ones', async () => {
      recallSetting.set(true);
      await openPage();
      const button = await screen.findByRole('button', { name: /Recall/ });
      await waitFor(() => expect(within(button).getByLabelText('1 due for review')).toBeInTheDocument());
      const sidebarRow = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
      expect(sidebarRow('Gmail Encryption System')).toHaveClass('flow-nav-recall-low');
      expect(sidebarRow('Encryption Process')).not.toHaveClass('flow-nav-recall'); // never added: no tint at all
      inFiles();
      expect(sidebarRow('Loose notes')).toHaveClass('flow-nav-recall', 'flow-nav-recall-high');
      expect(sidebarRow('Loose notes')).toHaveAccessibleName('Loose notes In recall · needs review: High');

      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      expect(api.recordViews).toHaveBeenCalledWith([11]);

      fireEvent.click(button);
      const menu = screen.getByRole('dialog', { name: 'Memory recall' });
      expect(within(menu).getByRole('button', { name: 'Loose notes' })).toBeInTheDocument();
      fireEvent.click(within(menu).getByRole('button', { name: 'Nonce' }));
      expect(await screen.findByTestId('flow-concept-card')).toHaveTextContent('Nonce');
      expect(screen.queryByRole('dialog', { name: 'Memory recall' })).not.toBeInTheDocument();
    });

    it('adds and removes flowcharts from the sidebar menu and the Recall menu', async () => {
      recallSetting.set(true);
      await openPage();
      await waitFor(() => expect(screen.getByRole('button', { name: /^Gmail Encryption System/ })).toHaveClass('flow-nav-recall'));
      const loads = vi.mocked(api.recallReviewList).mock.calls.length;

      fireEvent.contextMenu(screen.getByRole('button', { name: /^Encryption Process/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Add to recall' }));
      await waitFor(() => expect(api.addToRecall).toHaveBeenCalledWith(2));
      await waitFor(() => expect(vi.mocked(api.recallReviewList).mock.calls.length).toBe(loads + 1)); // the tint refreshes

      inFiles();
      fireEvent.contextMenu(screen.getByRole('button', { name: /^Loose notes/ }));
      expect(screen.getByRole('menuitem', { name: 'Remove from recall' })).toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Escape' });

      fireEvent.click(screen.getByRole('button', { name: /Recall/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove this flowchart from recall' }));
      await waitFor(() => expect(api.removeFromRecall).toHaveBeenCalledWith(1));
    });

    it('hides the suggested steps, lets you adjust them, then records knew / did not know', async () => {
      recallSetting.set(true);
      await openPage();
      fireEvent.click(await screen.findByRole('button', { name: /Recall/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Test this flowchart' }));

      await waitFor(() => expect(banner()).toHaveTextContent('2 steps hidden'));
      expect(recallState('Encrypt message')).toBe('hidden');
      expect(recallState('Valid?')).toBe('hidden');
      expect(screen.getByRole('button', { name: /Add step/ })).toBeDisabled();

      // Setup: clicking toggles which steps are hidden; it never opens the inspector.
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Valid?' }));
      fireEvent.click(within(canvas()).getByRole('button', { name: 'Send' }));
      expect(recallState('Valid?')).toBe('');
      expect(recallState('Send')).toBe('hidden');
      expect(screen.queryByTestId('flow-inspector')).not.toBeInTheDocument();

      fireEvent.click(within(banner()).getByRole('button', { name: 'Start test' }));
      expect(banner()).toHaveTextContent('2 left');

      fireEvent.click(within(canvas()).getByRole('button', { name: 'Encrypt message' }));
      expect(recallState('Encrypt message')).toBe('pending');
      expect(api.recordViews).toHaveBeenCalledWith([11]);
      fireEvent.click(within(canvas()).getByRole('button', { name: 'knew Encrypt message' }));
      expect(recallState('Encrypt message')).toBe('knew');

      fireEvent.click(within(canvas()).getByRole('button', { name: 'Send' }));
      fireEvent.click(within(canvas()).getByRole('button', { name: 'missed Send' }));

      expect(banner()).toHaveTextContent('You knew 1 of 2');
      expect(api.recordRecallResult).toHaveBeenCalledWith(11, true);
      expect(api.recordRecallResult).toHaveBeenCalledWith(13, false);
      expect(screen.queryByTestId('flow-inspector')).not.toBeInTheDocument();

      fireEvent.click(within(banner()).getByRole('button', { name: 'Done' }));
      expect(screen.queryByTestId('recall-banner')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Add step/ })).toBeEnabled();
    });

    it('opens the review list from the Recall menu and can test another flowchart from it', async () => {
      vi.mocked(api.recallReviewList).mockResolvedValue([
        { flowchart_id: 2, name: 'Encryption Process', need: 0.7, due: true, due_steps: 2, seen_steps: 2, total_steps: 2, last_seen_at: '2026-10-01T00:00:00Z', concepts: [] },
        { flowchart_id: 1, name: 'Gmail Encryption System', need: 0.1, due: false, due_steps: 0, seen_steps: 4, total_steps: 4, last_seen_at: '2026-11-03T00:00:00Z', concepts: [] },
      ]);
      vi.mocked(api.recallPlan).mockResolvedValue({ flowchart_id: 2, hidden_node_ids: [21], nodes: [] });
      recallSetting.set(true);
      await openPage();
      fireEvent.click(await screen.findByRole('button', { name: /Recall/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Review list' }));

      const dialog = await screen.findByRole('dialog', { name: 'Review list' });
      const rows = await within(dialog).findAllByTestId('recall-review-row');
      expect(rows[0]).toHaveTextContent('Encryption Process');

      fireEvent.click(within(rows[0]).getByRole('button', { name: 'Test Encryption Process' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '2'));
      expect(api.recallPlan).toHaveBeenCalledWith(2);
      expect(screen.queryByRole('dialog', { name: 'Review list' })).not.toBeInTheDocument();
      await waitFor(() => expect(recallState('AES-GCM encrypt')).toBe('hidden'));
      expect(banner()).toHaveTextContent('1 step hidden');
    });

    it('tests due concepts from a note, ten at a time, and leaves the note as it was', async () => {
      const note = { id: 5, name: 'Lecture', folder_id: null, sort_order: 0, created_at: '2026-11-01T09:00:00Z', updated_at: '2026-11-01T09:00:00Z', journal_date: null } as Note;
      vi.mocked(api.notes).mockResolvedValue([note]);
      vi.mocked(api.note).mockResolvedValue({ ...note, blocks: [{ id: 'a', text: 'Something I wrote', depth: 0, collapsed: false, style: 'text' }] } as never);
      vi.mocked(api.recallConcepts).mockResolvedValue([
        ...Array.from({ length: 12 }, (_, index) => ({ concept_id: 100 + index, name: `Idea ${index + 1}`, total: 2, due: 1 })),
        { concept_id: 200, name: 'Known', total: 1, due: 0 },
      ]);
      vi.mocked(api.conceptRecall).mockImplementation(async (id) => ({ concept_id: id, name: `Idea ${id - 99}`, questions: [{ attribute: 'runtime', lines: [{ depth: 0, text: 'fast' }], due: true, last_tested_at: null, intervals: { AGAIN: 1, HARD: 2, GOOD: 4, EASY: 6 } }] }));
      vi.mocked(api.recordConceptRecall).mockResolvedValue(undefined);
      vi.mocked(api.trashNote).mockClear();
      recallSetting.set(true);
      vi.mocked(api.vaults).mockResolvedValueOnce([{ id: 1, name: 'Study', sort_order: 0, recall_attributes: ['runtime'] }]);
      await openPage();
      fireEvent.click(screen.getByRole('tab', { name: /Journal/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Lecture' }));
      const line = await screen.findByText('Something I wrote');

      const button = screen.getByRole('button', { name: /Recall/ });
      expect(recallAttributes.get()).toEqual(['runtime']); // read with the notebook
      expect(within(button).getByLabelText('11 due for review')).toBeInTheDocument(); // ten concepts and a flowchart
      fireEvent.click(button);
      const menu = screen.getByRole('dialog', { name: 'Memory recall' });
      expect(within(menu).queryByRole('button', { name: 'Test this flowchart' })).not.toBeInTheDocument(); // none is showing
      expect(within(menu).getByRole('list', { name: 'Concepts due' }).children).toHaveLength(10);
      expect(menu).toHaveTextContent('2 more after these.');
      fireEvent.click(within(menu).getByRole('button', { name: 'Test 10 concepts' }));

      const test = await screen.findByTestId('concept-recall');
      expect(await within(test).findByRole('heading', { name: 'Idea 1' })).toBeInTheDocument();
      expect(test).toHaveTextContent('Concept 1 of 10. 1 left.');
      expect(line).not.toBeVisible();
      fireEvent.keyDown(window, { key: 'Delete' }); // never the note behind it
      expect(api.trashNote).not.toHaveBeenCalled();

      fireEvent.click(within(test).getByRole('button', { name: 'End' }));
      expect(screen.queryByTestId('concept-recall')).not.toBeInTheDocument();
      expect(line).toBeVisible();
      expect(line).toBeInTheDocument();
      recallAttributes.set([]);
    });

    it('opens the dashboard over a note, tests from it, and comes back to it', async () => {
      const note = { id: 5, name: 'Lecture', folder_id: null, sort_order: 0, created_at: '2026-11-01T09:00:00Z', updated_at: '2026-11-01T09:00:00Z', journal_date: null } as Note;
      vi.mocked(api.notes).mockResolvedValue([note]);
      vi.mocked(api.note).mockResolvedValue({ ...note, blocks: [{ id: 'a', text: 'Something I wrote', depth: 0, collapsed: false, style: 'text' }] } as never);
      vi.mocked(api.recallConcepts).mockResolvedValue([{ concept_id: 100, name: 'Idea 1', total: 1, due: 1 }]);
      vi.mocked(api.conceptRecall).mockResolvedValue({ concept_id: 100, name: 'Idea 1', questions: [{ attribute: 'runtime', lines: [{ depth: 0, text: 'fast' }], due: true, last_tested_at: null, intervals: { AGAIN: 1, HARD: 2, GOOD: 4, EASY: 6 } }] });
      const none = { again: 0, hard: 0, good: 0, easy: 0 };
      vi.mocked(api.recallDashboard).mockResolvedValue({
        days: 30, due_answers: 1, due_concepts: 1, due_soon: 0, reviewed_today: 0, totals: none, periods: [{ start: '2026-11-04', end: '2026-11-04', ...none }], attributes: [],
        concepts: [{ concept_id: 100, name: 'Idea 1', total: 1, due: 1, next_due: '2026-11-01', last_reviewed_at: null, ...none }],
      });
      vi.mocked(api.trashNote).mockClear();
      recallSetting.set(true);
      await openPage();
      fireEvent.click(screen.getByRole('tab', { name: /Journal/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Lecture' }));
      const line = await screen.findByText('Something I wrote');
      fireEvent.click(screen.getByRole('button', { name: /Recall/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
      expect(await screen.findByTestId('concept-dashboard')).toBeInTheDocument();
      expect(line).not.toBeVisible();
      fireEvent.keyDown(window, { key: 'Delete' }); // never the note behind it
      expect(api.trashNote).not.toHaveBeenCalled();

      fireEvent.click(await screen.findByRole('button', { name: 'Test 1 concept' }));
      expect(screen.queryByTestId('concept-dashboard')).not.toBeInTheDocument();
      fireEvent.click(within(await screen.findByTestId('concept-recall')).getByRole('button', { name: 'End' }));
      expect(await screen.findByTestId('concept-dashboard')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(line).toBeVisible();

      // Opening anything else leaves it too, even what was open behind it.
      fireEvent.click(screen.getByRole('button', { name: /Recall/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
      fireEvent.click(screen.getByRole('button', { name: 'Lecture' }));
      expect(screen.queryByTestId('concept-dashboard')).not.toBeInTheDocument();
    });

    it('goes from the dashboard back to the flowchart that was open', async () => {
      vi.mocked(api.recallDashboard).mockResolvedValue({ days: 30, due_answers: 0, due_concepts: 0, due_soon: 0, reviewed_today: 0, totals: { again: 0, hard: 0, good: 0, easy: 0 }, periods: [], attributes: [], concepts: [] });
      recallSetting.set(true);
      await openPage(); // flowchart 1
      fireEvent.click(await screen.findByRole('button', { name: /Recall/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
      expect(await screen.findByText(/Nothing to report yet/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^Gmail Encryption System/ }));
      expect(screen.queryByTestId('concept-dashboard')).not.toBeInTheDocument();
      expect(canvas()).toBeVisible();
    });

    it('opens a flowchart test from a note, over the flowchart that was open before it', async () => {
      const note = { id: 5, name: 'Lecture', folder_id: null, sort_order: 0, created_at: '2026-11-01T09:00:00Z', updated_at: '2026-11-01T09:00:00Z', journal_date: null } as Note;
      vi.mocked(api.notes).mockResolvedValue([note]);
      vi.mocked(api.note).mockResolvedValue({ ...note, blocks: [] } as never);
      recallSetting.set(true);
      await openPage(); // flowchart 1
      fireEvent.click(screen.getByRole('tab', { name: /Journal/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Lecture' }));
      await screen.findByTestId('note-editor');
      fireEvent.click(screen.getByRole('button', { name: /Recall/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Review list' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Test Gmail Encryption System' }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));
      expect(await screen.findByTestId('recall-banner')).toBeInTheDocument();
    });

    it('turning the setting off ends a running test', async () => {
      recallSetting.set(true);
      await openPage();
      fireEvent.click(await screen.findByRole('button', { name: /Recall/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Test this flowchart' }));
      await screen.findByTestId('recall-banner');

      act(() => { recallSetting.set(false); });
      expect(screen.queryByTestId('recall-banner')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Recall/ })).not.toBeInTheDocument();
      expect(recallState('Encrypt message')).toBe('');
    });
  });

  describe('outline notes', () => {
    const lecture = { id: 40, name: 'Lecture notes', folder_id: 2, sort_order: 0, created_at: '', updated_at: '' };
    const loose = { id: 41, name: 'Scratch', folder_id: null, sort_order: 0, created_at: '', updated_at: '' };
    const blocks = [{ id: 'a', text: 'Encrypt with [[c:1]]', depth: 0, collapsed: false }];

    beforeEach(() => {
      vi.mocked(api.notes).mockResolvedValue([lecture, loose]);
      vi.mocked(api.note).mockImplementation(async (id: number) => ({ ...(id === 40 ? lecture : loose), blocks: id === 40 ? blocks : [] }));
    });

    it('lists every note in the Journal, none in folders, and opens one in place of the canvas', async () => {
      await openPage();
      // Even a note an older version left in a folder: notes live in the Journal.
      expect(screen.queryByRole('treeitem', { name: 'Lecture notes' })).not.toBeInTheDocument();
      expect(screen.queryByRole('treeitem', { name: 'Scratch' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('tab', { name: /Journal/ }));
      const journal = screen.getByRole('tree', { name: 'Journal' });
      expect(within(journal).getByRole('treeitem', { name: 'Scratch' })).toHaveAttribute('aria-level', '1');
      expect(within(journal).getByRole('treeitem', { name: 'Lecture notes' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Lecture notes' }));
      const editor = await screen.findByTestId('note-editor');
      expect(within(editor).getByRole('textbox', { name: 'Note title' })).toHaveValue('Lecture notes');
      expect(screen.queryByTestId('mock-canvas')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Add step/ })).not.toBeInTheDocument();
      expect(screen.getByRole('treeitem', { name: 'Lecture notes' })).toHaveAttribute('aria-selected', 'true');

      // A concept link opens the shared concept card.
      fireEvent.click(within(editor).getByRole('button', { name: 'AES-GCM' }));
      expect(await screen.findByTestId('flow-concept-card')).toHaveTextContent('AES-GCM');

      fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
      fireEvent.click(screen.getByRole('button', { name: /^Gmail Encryption System/ }));
      await waitFor(() => expect(screen.getByTestId('mock-canvas')).toBeInTheDocument());
      expect(screen.queryByTestId('note-editor')).not.toBeInTheDocument();
    });

    it('makes notes only in the Journal: folder menus have no New note; + makes one and puts the cursor in its title', async () => {
      const created = { id: 42, name: '11/4/2026 9:00 AM', folder_id: null, sort_order: 0, created_at: '', updated_at: '', blocks: [] };
      vi.mocked(api.createNote).mockResolvedValue(created);
      vi.mocked(api.note).mockResolvedValue(created);
      vi.mocked(api.renameNote).mockResolvedValue({ ...created, name: 'Threat model' });
      await openPage();

      inFiles();
      fireEvent.contextMenu(screen.getByRole('button', { name: /^Security/ }));
      expect(screen.queryByRole('menuitem', { name: /New note/ })).not.toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.click(screen.getByRole('button', { name: 'New item' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /New note/ }));
      await waitFor(() => expect(api.createNote).toHaveBeenCalledWith({ name: expect.stringMatching(/^\d{1,2}\/\d{1,2}\/\d{4} /), folder_id: null }));
      const title = await screen.findByRole('textbox', { name: 'Note title' });
      await waitFor(() => expect(title).toHaveFocus());

      fireEvent.change(title, { target: { value: 'Threat model' } });
      fireEvent.keyDown(title, { key: 'Enter' });
      await waitFor(() => expect(api.renameNote).toHaveBeenCalledWith(42, 'Threat model'));
    });

    it('shows the saved note again after Undo or Redo changes it', async () => {
      await openPage();
      fireEvent.click(screen.getByRole('tab', { name: /Journal/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Lecture notes' }));
      const editor = await screen.findByTestId('note-editor');
      expect(await within(editor).findByRole('button', { name: 'AES-GCM' })).toBeInTheDocument();

      vi.mocked(api.note).mockResolvedValue({ ...lecture, blocks: [{ id: 'z', text: 'After redo', depth: 0, collapsed: false }] });
      act(() => emitWorkspaceChange({ changes: { entries: false, flowcharts: false, diagram_ids: [], notes: true }, replay: true }));
      expect(await screen.findByText('After redo')).toBeInTheDocument();
      expect(within(screen.getByTestId('note-editor')).queryByRole('button', { name: 'AES-GCM' })).not.toBeInTheDocument();
    });

    it('lists a flowchart that mentions the concept once, as its /flowchart lines and its drawing', async () => {
      const written = { ...flowchart(9, 'Weekly review', null, 0), note_id: 41, source_block_id: 'f' };
      vi.mocked(api.flowchart).mockImplementation(async (id: number) => (id === 9 ? detail(written, [node(90, 9, 'Plan the week', 'start'), node(91, 9, 'Spaced Repetition', 'end')]) : id === 1 ? project : encryption));
      vi.mocked(api.conceptMentions).mockResolvedValue({
        concept_id: 1, notes: [], steps: [],
        flowcharts: [{ flowchart_id: 9, name: 'Weekly review', owner: 'note', owner_id: 41, owner_name: 'Sunday planning', block_id: 'f', lines: [[0, '/flowchart Weekly review'], [1, 'Plan the week'], [1, 'Spaced Repetition']] }],
      });
      await openPage();
      fireEvent.click(screen.getByRole('button', { name: 'AES-GCM' }));
      const mentions = await within(await screen.findByTestId('concept-page')).findByRole('region', { name: 'Mentioned in' });
      expect(mentions.querySelector('.flow-mention-formula')).toHaveTextContent('/flowchart Weekly review Plan the week Spaced Repetition');
      const box = await within(mentions).findByTestId('flowchart-box');
      expect(await within(box).findByTestId('mock-canvas')).toHaveAttribute('data-flowchart-id', '9');
      expect(mentions).not.toHaveTextContent('Step in'); // not again step by step
    });

    it('typesets the maths in a mentioning line', async () => {
      vi.mocked(api.conceptMentions).mockResolvedValue({
        concept_id: 1,
        notes: [{ note_id: 41, note_name: 'Problem set', block_id: 'q', text: String.raw`Table is $(m+1) \times (n+1)$` }],
        steps: [],
      });
      await openPage();
      fireEvent.click(screen.getByRole('button', { name: 'AES-GCM' }));
      const mentions = await within(await screen.findByTestId('concept-page')).findByRole('region', { name: 'Mentioned in' });
      const row = (await within(mentions).findByText('Problem set')).closest('button')!;
      expect(row.querySelector('.note-math')).toHaveAttribute('data-tex', String.raw`(m+1) \times (n+1)`);
      expect(row).not.toHaveTextContent('$'); // typeset, not shown as $…$
    });

    it("lists a concept's backlinks and jumps to the bullet or the step", async () => {
      vi.mocked(api.conceptMentions).mockResolvedValue({
        concept_id: 1,
        notes: [{ note_id: 40, note_name: 'Lecture notes', block_id: 'a', text: 'Encrypt with AES-GCM', under: [[1, 'A 96-bit nonce, never reused'], [2, 'Counter mode underneath']] }],
        steps: [{ node_id: 11, flowchart_id: 1, flowchart_name: 'Gmail Encryption System', label: 'Encrypt message' }],
      });
      await openPage();
      fireEvent.click(screen.getByRole('button', { name: 'AES-GCM' }));
      const conceptPage = await screen.findByTestId('concept-page');
      const mentions = await within(conceptPage).findByRole('region', { name: 'Mentioned in' });
      expect(api.conceptMentions).toHaveBeenCalledWith(1);
      expect(mentions).toHaveTextContent('Lecture notesEncrypt with AES-GCMA 96-bit nonce, never reusedCounter mode underneath'); // in full, with what's under it
      expect(mentions.querySelectorAll('.flow-mention-under')).toHaveLength(2);
      expect(mentions).toHaveTextContent('Encrypt messageStep in Gmail Encryption System');

      fireEvent.click(within(mentions).getByRole('button', { name: /Lecture notes/ }));
      const editor = await screen.findByTestId('note-editor');
      await waitFor(() => expect(editor.querySelector('[data-block-row="a"]')).toHaveClass('note-block-flash'));
      expect(screen.queryByTestId('flow-concept-card')).not.toBeInTheDocument();

      fireEvent.click(within(editor).getByRole('button', { name: 'AES-GCM' }));
      fireEvent.click(within(await screen.findByRole('region', { name: 'Mentioned in' })).getByRole('button', { name: /Encrypt message/ }));
      await waitFor(() => expect(canvas()).toHaveAttribute('data-selected', '11'));
      expect(screen.queryByTestId('note-editor')).not.toBeInTheDocument();
      expect(await screen.findByTestId('flow-inspector')).toBeInTheDocument();
    });

    it('renames, moves and trashes notes through the sidebar menu', async () => {
      vi.mocked(api.trashNote).mockResolvedValue(undefined);
      await openPage();
      fireEvent.click(screen.getByRole('tab', { name: /Journal/ }));
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Scratch' }));
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Rename', 'Move to Trash']); // notes don't go into folders
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
      await waitFor(() => expect(api.trashNote).toHaveBeenCalledWith(41));
    });
  });

  describe('journal', () => {
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const today = { id: 50, name: 'Today note', folder_id: null, sort_order: 0, created_at: now.toISOString(), updated_at: '', journal_date: day, send_count: 1 };
    const scratch = { id: 41, name: 'Scratch', folder_id: null, sort_order: 0, created_at: now.toISOString(), updated_at: '' };
    const marked = [{ id: 's', text: 'Bellman-Ford', depth: 0, collapsed: false, kind: 'send' as const }, { id: 't', text: 'Relaxes every edge', depth: 1, collapsed: false }];

    beforeEach(() => {
      vi.mocked(api.notes).mockResolvedValue([today, scratch]);
      vi.mocked(api.journalToday).mockResolvedValue({ ...today, blocks: marked });
      vi.mocked(api.note).mockImplementation(async (id: number) => (id === 50 ? { ...today, blocks: marked } : { ...scratch, blocks: [] }));
      vi.mocked(api.promoteSuggestion).mockResolvedValue({ folder_id: null, folder_name: 'Inbox', inbox: true });
    });

    it("starts on today's note, with the Journal shown and loose notes in it rather than in the files", async () => {
      render(<FlowchartPage entries={entries} startInJournal />);
      const editor = await screen.findByTestId('note-editor');
      expect(within(editor).getByRole('textbox', { name: 'Note title' })).toHaveValue('Today note');
      expect(api.journalToday).toHaveBeenCalledWith(day, expect.stringMatching(/^\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d{2}/)); // named with the time
      await waitFor(() => expect(screen.getByRole('tab', { name: /Journal/ })).toHaveAttribute('aria-selected', 'true'));
      const journal = screen.getByRole('tree', { name: 'Journal' });
      expect(within(journal).getByRole('treeitem', { name: 'Today note' })).toHaveAttribute('aria-selected', 'true');
      expect(within(journal).getByRole('treeitem', { name: 'Scratch' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
      const files = screen.getByRole('tree', { name: 'Folders, flowcharts, and concepts' });
      expect(within(files).getAllByRole('treeitem').length).toBeGreaterThan(0);
      expect(within(files).queryByRole('treeitem', { name: 'Scratch' })).not.toBeInTheDocument();
    });

    it('keeps a dated note’s row in the Journal showing its first line as you write it', async () => {
      const name = `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()} 09:12`;
      const dated = { ...today, name, send_count: 0, first_line: 'Old start', blocks: [{ id: 'l', text: 'Old start', depth: 0, collapsed: false, style: 'text' as const }] };
      vi.mocked(api.notes).mockResolvedValue([dated]);
      vi.mocked(api.journalToday).mockResolvedValue(dated);
      vi.mocked(api.note).mockResolvedValue(dated);
      vi.mocked(api.updateNote).mockImplementation(async (_id, payload) => ({ ...dated, ...payload, first_line: payload.blocks?.[0]?.text ?? '' }));
      render(<FlowchartPage entries={entries} startInJournal />);
      const editor = await screen.findByTestId('note-editor');
      const row = await screen.findByRole('treeitem', { name });
      expect(row).toHaveAccessibleDescription('Old start');
      fireEvent.mouseDown(within(editor).getByTestId('note-block').querySelector('.note-text')!);
      const input = within(editor).getByDisplayValue('Old start');
      fireEvent.change(input, { target: { value: 'New start' } });
      fireEvent.blur(input);
      await waitFor(() => expect(screen.getByRole('treeitem', { name })).toHaveAccessibleDescription('New start'));
    });

    it('sends a ◇ line once you move on from it, with no popup, and keeps the link left behind', async () => {
      const lines = [...marked, { id: 'x', text: 'Next', depth: 0, collapsed: false }];
      vi.mocked(api.journalToday).mockResolvedValue({ ...today, blocks: lines });
      vi.mocked(api.note).mockResolvedValue({ ...today, blocks: lines });
      vi.mocked(api.updateNote).mockImplementation(async () => ({ ...today, blocks: lines }));
      vi.mocked(api.promote).mockResolvedValue({
        note: { ...today, send_count: 0, blocks: [{ id: 's', text: '→ [[c:1]]', depth: 0, collapsed: false }, lines[2]] },
        kind: 'concept', item_id: 1, item_name: 'Bellman-Ford', folder_id: 3,
      });
      const notices: (string | null | undefined)[] = [];
      const stop = subscribeWorkspaceChanges((change) => { if (change.notice) notices.push(change.notice); });
      render(<FlowchartPage entries={entries} startInJournal />);
      const editor = await screen.findByTestId('note-editor');
      const rows = () => within(screen.getByTestId('note-editor')).getAllByTestId('note-block');
      fireEvent.mouseDown(rows()[0].querySelector('.note-text')!);
      expect(rows()).toHaveLength(3); // the ◇ line, the note under it, and the next line
      fireEvent.mouseDown(rows()[2].querySelector('.note-text')!);
      await waitFor(() => expect(api.promote).toHaveBeenCalledWith(50, { block_id: 's', kind: 'concept', name: 'Bellman-Ford', folder_id: null, auto: true }));
      expect(await within(editor).findByRole('button', { name: 'AES-GCM' })).toBeInTheDocument();
      expect(rows()).toHaveLength(2);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => expect(notices.some((notice) => notice?.startsWith('Sent “Bellman-Ford”'))).toBe(true));
      stop();
    });

    it('Alt+N makes a general note named by the date and time, opens it with the title selected; opening clears new marks', async () => {
      const made = { id: 60, name: 'x', folder_id: null, sort_order: 0, created_at: now.toISOString(), updated_at: '', blocks: [] };
      vi.mocked(api.createNote).mockImplementation(async (payload) => ({ ...made, name: payload.name }));
      vi.mocked(api.note).mockImplementation(async (id: number) => (id === 60 ? made : id === 50 ? { ...today, blocks: marked } : { ...scratch, is_new: true, blocks: [] }));
      vi.mocked(api.notes).mockResolvedValue([today, { ...scratch, is_new: true }]);
      vi.mocked(api.seen).mockResolvedValue(undefined);
      render(<FlowchartPage entries={entries} startInJournal />);
      await screen.findByTestId('note-editor');
      // Alt+N, even while typing in a note.
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Note title' }), { key: 'n', code: 'KeyN', altKey: true });
      await waitFor(() => expect(api.createNote).toHaveBeenCalled());
      expect(vi.mocked(api.createNote).mock.calls[0][0]).toEqual({ name: expect.stringMatching(/^\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d{2}/), folder_id: null });
      const title = await screen.findByRole('textbox', { name: 'Note title' });
      await waitFor(() => expect(title).toHaveFocus());

      expect(screen.getByRole('treeitem', { name: 'Scratch' }).querySelector('svg')).toHaveClass('flow-nav-icon-new');
      expect(screen.getByRole('treeitem', { name: 'Scratch' }).querySelector('.flow-nav-row')).toHaveClass('flow-nav-row-new'); // its row outlined
      fireEvent.click(screen.getByRole('button', { name: /^Scratch/ }));
      await waitFor(() => expect(api.seen).toHaveBeenCalledWith('note', 41));
      expect(screen.getByRole('treeitem', { name: 'Scratch' }).querySelector('svg')).not.toHaveClass('flow-nav-icon-new');
      expect(screen.getByRole('treeitem', { name: 'Scratch' }).querySelector('.flow-nav-row')).not.toHaveClass('flow-nav-row-new'); // opened: no outline
    });

    it('nothing hides by itself: Ctrl+B hides the sidebar and brings it back; the top bar can be pulled up', async () => {
      const { container, unmount } = render(<FlowchartPage entries={entries} startInJournal />);
      const editor = await screen.findByTestId('note-editor');
      const header = container.querySelector('header')!;
      const sidebar = () => screen.getByTestId('flow-navigator');
      const notices: (string | null | undefined)[] = [];
      const stop = subscribeWorkspaceChanges((change) => { if (change.notice) notices.push(change.notice); });
      fireEvent.mouseDown(within(editor).getAllByTestId('note-block')[0].querySelector('.note-text')!);
      const line = within(editor).getByRole('textbox', { name: 'Bullet text' });
      fireEvent.keyDown(line, { key: 'a' });
      expect(header).not.toHaveClass('flow-topbar-hidden'); // writing moves nothing
      expect(sidebar()).not.toHaveClass('flow-nav-hidden');
      expect(screen.queryByRole('button', { name: /navigator/i })).not.toBeInTheDocument();

      fireEvent.keyDown(line, { key: 'b', ctrlKey: true }); // also while writing
      expect(sidebar()).toHaveClass('flow-nav-hidden');
      expect(notices).toEqual(['Sidebar hidden · Ctrl B brings it back']);
      fireEvent.mouseMove(window, { clientX: 400, clientY: 300 });
      fireEvent.mouseMove(window, { clientX: 3, clientY: 300 });
      expect(sidebar()).toHaveClass('flow-nav-hidden'); // the left edge does nothing
      unmount();
      render(<FlowchartPage entries={entries} startInJournal />);
      await screen.findByTestId('note-editor');
      expect(sidebar()).toHaveClass('flow-nav-hidden'); // as you left it
      fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
      expect(sidebar()).not.toHaveClass('flow-nav-hidden');
      stop();

      const top = document.querySelector('header')!;
      // (jsdom's PointerEvent has no coordinates; a MouseEvent of the same type carries them.)
      fireEvent(top, new MouseEvent('pointerdown', { bubbles: true, clientY: 30 }));
      fireEvent(window, new MouseEvent('pointermove', { clientY: 5 }));
      fireEvent(window, new MouseEvent('pointerup', {}));
      expect(top).toHaveClass('flow-topbar-hidden');
      fireEvent.mouseMove(window, { clientX: 300, clientY: 2 });
      expect(top).toHaveClass('flow-topbar-hidden'); // still at the edge where the pull ended: it stays away
      fireEvent.mouseMove(window, { clientX: 300, clientY: 200 });
      fireEvent.mouseMove(window, { clientX: 300, clientY: 2 });
      expect(top).not.toHaveClass('flow-topbar-hidden');
      // The alignment buttons sit in the top bar while a note is open.
      expect(within(top).getByRole('group', { name: 'Align the line' })).toBeInTheDocument();
    });

    it('loads the Journal a page at a time, and the next page when asked', async () => {
      const page = (from: number, count: number) => Array.from({ length: count }, (_, index) => ({
        id: 500 + from + index, name: `Note ${from + index}`, folder_id: null, sort_order: 0, created_at: new Date(2026, 9, 30 - Math.floor((from + index) / 3)).toISOString(), updated_at: '',
      }));
      vi.mocked(api.notes).mockImplementation(async (paging?: { offset: number; limit: number }) => (paging ? page(paging.offset, paging.offset === 0 ? paging.limit : 5) : []));
      render(<FlowchartPage entries={entries} startInJournal />);
      await screen.findByTestId('note-editor');
      expect(api.notes).toHaveBeenCalledWith({ offset: 0, limit: NOTES_PAGE });
      const older = await screen.findByRole('button', { name: 'Older notes' });
      fireEvent.click(older);
      await waitFor(() => expect(api.notes).toHaveBeenCalledWith({ offset: NOTES_PAGE, limit: NOTES_PAGE }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Older notes' })).not.toBeInTheDocument()); // a short page: that was the end
      expect(screen.getByRole('treeitem', { name: `Note ${NOTES_PAGE + 4}` })).toBeInTheDocument();
    });

    it('keeps the canvas when a link asks for a flowchart', async () => {
      window.history.replaceState(null, '', '/?flowchart=1');
      render(<FlowchartPage entries={entries} startInJournal />);
      await waitFor(() => expect(canvas()).toHaveAttribute('data-flowchart-id', '1'));
      expect(api.journalToday).not.toHaveBeenCalled();
    });
  });
});
