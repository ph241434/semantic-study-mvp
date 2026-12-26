import '@testing-library/jest-dom/vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Concept, Flowchart, KnowledgeEntry } from '../types';

vi.mock('../api/client', () => ({
  api: {
    createKnowledgeEntry: vi.fn(),
    createFlowchart: vi.fn(),
    createFlowNode: vi.fn(),
  },
}));

import { buildFolderTree, FILES_SORT_KEY, FlowNavigator, journalDays, SIDEBAR_VIEW_KEY, type CreationRequest } from './FlowNavigator';
import { api } from '../api/client';

function folder(id: number, name: string, parentId: number | null, sortOrder = 0): KnowledgeEntry {
  return { id, parent_id: parentId, name, entry_type: 'folder', concept_id: null, sort_order: sortOrder };
}

function flowchart(id: number, name: string, folderId: number | null, sortOrder = 0): Flowchart {
  return { id, name, description: '', folder_id: folderId, sort_order: sortOrder, node_count: 0, edge_count: 0, used_by_count: 0, created_at: '', updated_at: '' };
}

const noop = () => {};

function navProps(overrides: Partial<ComponentProps<typeof FlowNavigator>> = {}): ComponentProps<typeof FlowNavigator> {
  return {
    entries: [] as KnowledgeEntry[],
    flowcharts: [] as Flowchart[],
    concepts: [] as Concept[],
    currentFlowchartId: null,
    currentFolderId: null,
    creationRequest: null as CreationRequest | null,
    onRequestCreation: noop,
    onOpenFlowchart: noop,
    onSelectConcept: noop,
    onEntryCreated: noop,
    onFlowchartCreated: noop,
    onAddStep: noop,
    ...overrides,
  };
}

/** Opens a folder: Files then lists only what's in it. */
const openFolder = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
/** Every row listed right now, in order. */
const listed = () => screen.queryAllByRole('treeitem').map((item) => item.dataset.label);

function renderNav(overrides: Partial<ComponentProps<typeof FlowNavigator>> = {}) {
  return render(<FlowNavigator {...navProps(overrides)} />);
}

describe('journalDays', () => {
  const note = (id: number, name: string, journal: string | null, created: string) => ({ id, name, folder_id: null, sort_order: 0, created_at: created, updated_at: '', journal_date: journal });

  it('lists an evening note under the day it was written here, not the next day it already was in UTC', () => {
    const evening = new Date(2026, 11, 24, 19, 17);
    expect(journalDays([note(1, '12/24/2026 7:17 P', null, evening.toISOString())]).map((day) => day.label)).toEqual(['12/24/2026']);
  });

  it('lists each exact date, newest first, with every note of that day under it', () => {
    const days = journalDays([
      note(1, '12/30/2025 9:00 AM', '2025-12-30', '2025-12-30T09:00:00'),
      note(2, '11/4/2026 8:00 AM', '2026-11-04', '2026-11-04T08:00:00'),
      note(3, 'Exam prep', '2026-11-03', '2026-11-03T08:00:00'),
      note(4, '11/3/2026 8:15 PM', null, '2026-11-03T20:15:00'),
      note(5, '11/4/2026 12:00 PM', null, '2026-11-04T12:00:00'),
      note(6, '11/4/2026 07:30', null, '2026-11-04T07:30:00'), // before that day's daily note was started
    ]);
    expect(days.map((day) => [day.label, day.notes.map((item) => item.id)])).toEqual([
      ['11/4/2026', [5, 2, 6]], ['11/3/2026', [4, 3]], ['12/30/2025', [1]],
    ]);
  });
});

describe('FlowNavigator: Journal and Files', () => {
  const created = new Date().toISOString();
  const journalNotes = [
    { id: 1, name: '11/4/2026', folder_id: null, sort_order: 0, created_at: created, updated_at: '', journal_date: '2026-11-04', send_count: 2 },
    { id: 2, name: 'Filed', folder_id: 7, sort_order: 0, created_at: created, updated_at: '' },
    { id: 3, name: 'Old day', folder_id: null, sort_order: 0, created_at: created, updated_at: '', journal_date: '2025-03-02' },
  ];
  const journalProps = (overrides: Partial<ComponentProps<typeof FlowNavigator>> = {}) => ({
    notes: journalNotes,
    entries: [folder(7, 'Algorithms', null)],
    flowcharts: [flowchart(5, 'Shortest paths', 7)],
    onOpenToday: vi.fn(),
    onCreateNote: vi.fn(),
    ...overrides,
  });
  afterEach(() => { cleanup(); [SIDEBAR_VIEW_KEY, FILES_SORT_KEY].forEach((key) => localStorage.removeItem(key)); });

  it('shows the journal as its own list of dates, apart from the files, each date over its notes', () => {
    const props = journalProps();
    renderNav(props);
    expect(screen.getByRole('tab', { name: /Journal/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Journal/ })).toHaveTextContent(/^Journal$/); // no running total of lines to send
    const journal = screen.getByRole('tree', { name: 'Journal' });
    expect(within(journal).queryByRole('treeitem', { name: 'Algorithms' })).not.toBeInTheDocument();
    expect(within(journal).getByRole('treeitem', { name: 'Filed' })).toBeInTheDocument(); // notes live in the Journal, even one an older version filed

    // Each exact date is a plain heading (nothing to click or fold), with that day's notes under it.
    const day = within(journal).getByRole('group', { name: '3/2/2025' });
    expect(within(day).getByText('3/2/2025').closest('button')).toBeNull();
    expect(within(day).getAllByRole('treeitem').map((item) => item.dataset.label)).toEqual(['Old day']);
    expect(within(journal).queryByRole('button', { name: /March|November/ })).not.toBeInTheDocument();

    // No Today or General note buttons: the app opens on today's note, and + (or Alt+N) makes a note.
    expect(within(journal).queryByRole('button', { name: /Today|General note/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New item' }));
    const newNote = screen.getByRole('menuitem', { name: /New note/ });
    expect(newNote).toHaveTextContent('Alt N');
    expect(newNote).toHaveAttribute('aria-keyshortcuts', 'Alt+N');
    fireEvent.click(newNote);
    expect(props.onCreateNote).toHaveBeenCalledWith(null);
  });

  it('lists a note named by date and time as its time and first line, and one you named as its name', () => {
    const dated = (id: number, name: string, first_line: string, journal_date = '2026-11-04') => ({ id, name, folder_id: null, sort_order: id, created_at: `${journal_date}T09:00:00`, updated_at: '', journal_date, first_line });
    renderNav(journalProps({
      concepts: [{ id: 4, name: 'Heap' } as Concept],
      notes: [
        dated(1, '11/4/2026 09:12', 'Lecture on [[c:4]] runs in $O(\\log n)$'), dated(2, '11/4/2026 10:30', ''), dated(3, '11/4/2026 11:00', 'why:: Because [[c:4]]'),
        dated(4, 'Exam prep', 'Not shown'), dated(5, '11/3/2026 23:59', 'Named for the day before'), dated(6, '11/4/2026 12:00', "flowchart:: Kahn's algorithm"),
      ],
    }));
    const journal = screen.getByRole('tree', { name: 'Journal' });
    // Its full name stays its name; what's shown is the time, then the line with the concept by name and maths drawn.
    const first = within(journal).getByRole('treeitem', { name: '11/4/2026 09:12' });
    expect(within(first).getByText('09:12')).toBeInTheDocument();
    expect(document.getElementById(first.getAttribute('aria-describedby')!)).toHaveTextContent(/^Lecture on Heap runs in/);
    expect(first.querySelector('.note-math')).toHaveAttribute('data-tex', 'O(\\log n)');
    expect(within(journal).getByRole('treeitem', { name: '11/4/2026 10:30' })).toHaveTextContent(/10:30$/); // nothing written yet: just the time
    expect(within(journal).getByRole('treeitem', { name: '11/4/2026 11:00' })).toHaveAccessibleDescription('why: Because Heap');
    expect(within(journal).getByRole('treeitem', { name: '11/4/2026 12:00' })).toHaveAccessibleDescription("Kahn's algorithm");
    expect(within(journal).getByRole('treeitem', { name: 'Exam prep' })).toHaveTextContent(/^Exam prep$/);
    expect(within(journal).getByRole('treeitem', { name: '11/3/2026 23:59' })).toHaveTextContent(/^11\/3\/2026 23:59$/); // another day's date isn't dropped
  });

  it('counts flowcharts / concepts on folders, with a plain green number for what is new, green new names, and orders by Recent', () => {
    renderNav(journalProps({
      notes: journalNotes.filter((note) => note.folder_id === null), // stamped with today's time: they'd decide the Recent order
      entries: [
        { ...folder(7, 'Algorithms', null), created_at: '2026-01-01T00:00:00' },
        { ...folder(8, 'Graphs', 7), created_at: '2026-01-02T00:00:00' },
        { ...folder(9, 'Cooking', null, 1), created_at: '2026-11-05T00:00:00' },
        { id: 20, parent_id: 8, name: 'Dijkstra', entry_type: 'concept', concept_id: 1, sort_order: 0, created_at: '2026-01-03T00:00:00' },
        { id: 21, parent_id: 8, name: 'Bellman-Ford', entry_type: 'concept', concept_id: 2, sort_order: 1, created_at: '2026-11-04T00:00:00', is_new: true },
      ],
      flowcharts: [flowchart(5, 'Shortest paths', 8)],
    }));
    fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
    const files = screen.getByRole('tree', { name: 'Folders, flowcharts, and concepts' });
    const algorithms = within(files).getByRole('treeitem', { name: 'Algorithms' });
    expect(within(algorithms).getAllByRole('button')[0]).toHaveTextContent('Algorithms1/21');
    expect(algorithms.querySelector('.flow-nav-new-count')).toHaveTextContent(/^1$/); // just a green number, no symbol
    expect(algorithms).toHaveAttribute('aria-description', '1 flowcharts and 2 concepts including subfolders, 1 new');

    expect(listed()).toEqual(['Algorithms', 'Cooking']); // as arranged, and only the top level
    fireEvent.click(screen.getByRole('button', { name: 'Recent' }));
    expect(listed()).toEqual(['Cooking', 'Algorithms']); // Cooking was made Nov 5; Algorithms last got something Nov 4
    expect(localStorage.getItem(FILES_SORT_KEY)).toBe('recent');
    openFolder('Algorithms');
    openFolder('Graphs');
    expect(listed()).toEqual(['Shortest paths', 'Bellman-Ford', 'Dijkstra']);
    expect(within(files).getByRole('treeitem', { name: 'Bellman-Ford' }).querySelector('svg')).toBeNull(); // every row in Files is a concept: no icon
    expect(within(files).getByRole('treeitem', { name: 'Bellman-Ford' }).querySelector('.flow-nav-row')).toHaveClass('flow-nav-row-new'); // outlined while new
    expect(within(files).getByRole('treeitem', { name: 'Bellman-Ford' }).querySelector('.flow-nav-name')!.className).toBe('flow-nav-name'); // the name stays plain
    expect(within(files).getByRole('treeitem', { name: 'Dijkstra' }).querySelector('.flow-nav-row')).not.toHaveClass('flow-nav-row-new');

    fireEvent.click(screen.getByRole('tab', { name: /Files/ })); // the tab goes back to the top level
    fireEvent.click(screen.getByRole('button', { name: 'Manual' }));
    openFolder('Algorithms');
    openFolder('Graphs');
    expect(listed()).toEqual(['Shortest paths', 'Dijkstra', 'Bellman-Ford']);
    expect(screen.queryByRole('button', { name: /^Concepts/ })).not.toBeInTheDocument(); // no separate concepts list
  });

  it('shows a waiting count on a note as a plain green number, and offers older notes at the end of the list', () => {
    const onLoadMoreNotes = vi.fn();
    renderNav(journalProps({ hasMoreNotes: true, onLoadMoreNotes }));
    const daily = screen.getByRole('treeitem', { name: '11/4/2026' });
    expect(daily.querySelector('.flow-nav-new-count')).toHaveTextContent(/^2$/);
    expect(daily).not.toHaveTextContent('◇');
    fireEvent.click(screen.getByRole('button', { name: 'Older notes' }));
    expect(onLoadMoreNotes).toHaveBeenCalled();
    cleanup();
    renderNav(journalProps());
    expect(screen.queryByRole('button', { name: 'Older notes' })).not.toBeInTheDocument(); // nothing more to load
  });

  it('switches to the files, remembers the choice, and shows whichever one holds what is opened', () => {
    const view = renderNav(journalProps());
    fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
    const files = screen.getByRole('tree', { name: 'Folders, flowcharts, and concepts' });
    expect(within(files).getByRole('treeitem', { name: 'Algorithms' })).toBeInTheDocument();
    expect(within(files).queryByRole('treeitem', { name: '11/4/2026' })).not.toBeInTheDocument();
    expect(localStorage.getItem(SIDEBAR_VIEW_KEY)).toBe('files');

    view.rerender(<FlowNavigator {...navProps(journalProps({ currentNoteId: 1 }))} />);
    expect(screen.getByRole('tab', { name: /Journal/ })).toHaveAttribute('aria-selected', 'true');
    view.rerender(<FlowNavigator {...navProps(journalProps({ currentNoteId: null, currentFlowchartId: 5 }))} />);
    expect(screen.getByRole('tab', { name: /Files/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: 'Algorithms' })).toBeInTheDocument(); // in the folder that holds it
    expect(listed()).toEqual(['Shortest paths']);
  });

  it('shows the Inbox as a plain heading over what is not sorted yet, apart from the folders, in either order', () => {
    renderNav(journalProps({
      entries: [folder(7, 'Algorithms', null, 0), folder(8, 'Inbox', null, 5), folder(9, 'Cooking', null, 1), { id: 30, parent_id: 8, name: 'Tea', entry_type: 'concept', concept_id: 3, sort_order: 0 }],
      flowcharts: [flowchart(4, 'Loose chart', null)],
    }));
    fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
    const files = screen.getByRole('tree', { name: 'Folders, flowcharts, and concepts' });
    const inbox = within(files).getByRole('group', { name: 'Inbox' });
    expect(within(files).queryByRole('treeitem', { name: 'Inbox' })).not.toBeInTheDocument(); // not a folder row
    expect(within(inbox).getByText('Inbox').closest('button')).toBeNull(); // nothing to click
    expect(within(inbox).getAllByRole('treeitem').map((item) => item.dataset.label)).toEqual(['Tea', 'Loose chart']);
    const order = () => [...files.children].map((child) => child.getAttribute('aria-label') === 'Inbox' ? 'INBOX' : child.getAttribute('data-label') ?? (child.getAttribute('role') === 'separator' ? '—' : null)).filter(Boolean);
    expect(order()).toEqual(['INBOX', '—', 'Algorithms', 'Cooking']);
    fireEvent.click(screen.getByRole('button', { name: 'Recent' }));
    expect(order().slice(0, 2)).toEqual(['INBOX', '—']);
  });

  it('lists only concepts in Files: notes stay in the Journal', () => {
    renderNav(journalProps());
    fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
    const files = screen.getByRole('tree', { name: 'Folders, flowcharts, and concepts' });
    expect(within(files).queryByRole('treeitem', { name: 'Filed' })).not.toBeInTheDocument(); // even one left in a folder by an older version
  });

  it('has no switch and no journal without the journal actions', () => {
    const loose = { id: 1, name: 'Loose', folder_id: null, sort_order: 0, created_at: '', updated_at: '' };
    renderNav({ notes: [loose] });
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('treeitem', { name: 'Loose' })).not.toBeInTheDocument(); // only concepts in Files
  });
});

describe('FlowNavigator: context menus', () => {
  afterEach(cleanup);

  it('root/background right-click shows New folder, and no New flowchart (flowcharts are written on concept pages)', () => {
    renderNav();
    fireEvent.contextMenu(screen.getByTestId('flow-nav-scroll'));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'New folder' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'New flowchart' })).not.toBeInTheDocument();
  });

  it('a folder right-click makes a folder inside that folder', () => {
    const entries = [folder(1, 'Algorithms', null)];
    const onRequestCreation = vi.fn();
    renderNav({ entries, onRequestCreation });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Algorithms' }));
    expect(screen.queryByRole('menuitem', { name: 'New flowchart' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder' }));
    expect(onRequestCreation).toHaveBeenCalledWith({ kind: 'folder', parentId: 1 });
  });

  it('a flowchart right-click shows only Add step', () => {
    const flowcharts = [flowchart(1, 'Dijkstra', null)];
    renderNav({ flowcharts });
    fireEvent.contextMenu(screen.getByRole('button', { name: /Dijkstra/ }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
    expect(within(menu).getByRole('menuitem', { name: 'Add step' })).toBeInTheDocument();
  });

  it('selecting Add step calls onAddStep immediately, with no form and no request state', () => {
    const flowcharts = [flowchart(1, 'Dijkstra', null)];
    const onAddStep = vi.fn();
    renderNav({ flowcharts, onAddStep });
    fireEvent.contextMenu(screen.getByRole('button', { name: /Dijkstra/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add step' }));
    expect(onAddStep).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('group').filter((group) => !['Order folders', 'Inbox'].includes(group.getAttribute('aria-label') ?? ''))).toHaveLength(0);
  });

  it('closes on outside click, on Escape, and after selecting an item', () => {
    renderNav();
    fireEvent.contextMenu(screen.getByTestId('flow-nav-scroll'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    fireEvent.contextMenu(screen.getByTestId('flow-nav-scroll'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    fireEvent.contextMenu(screen.getByTestId('flow-nav-scroll'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('right-clicking inside an open folder makes things there; its name has the folder\'s own actions', () => {
    const onRequestCreation = vi.fn();
    renderNav({ entries: [folder(1, 'Algorithms', null)], onRequestCreation, onRenameItem: vi.fn(), onTrashItem: vi.fn() });
    openFolder('Algorithms');
    fireEvent.contextMenu(screen.getByTestId('flow-nav-scroll'));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['New folder']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder' }));
    expect(onRequestCreation).toHaveBeenCalledWith({ kind: 'folder', parentId: 1 });
    fireEvent.contextMenu(screen.getByRole('heading', { name: 'Algorithms' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['New folder', 'Rename', 'Move to Trash']);
  });
});

describe('FlowNavigator: opening folders', () => {
  afterEach(cleanup);
  const entries: KnowledgeEntry[] = [folder(1, 'Courses', null), folder(2, 'Algorithms', 1), folder(3, 'Security', null, 1), folder(9, 'Inbox', null, 5),
    { id: 20, parent_id: 2, name: 'Heap', entry_type: 'concept', concept_id: 1, sort_order: 0 },
    { id: 21, parent_id: 9, name: 'Unsorted', entry_type: 'concept', concept_id: 2, sort_order: 0 }];

  it('shows only what is in the folder you open, and the way back up', () => {
    renderNav({ entries });
    expect(listed()).toEqual(['Unsorted', 'Courses', 'Security']); // the top level alone: nothing inside a folder yet
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();

    openFolder('Courses');
    expect(listed()).toEqual(['Algorithms']);
    expect(screen.getByRole('heading', { name: 'Courses' })).toBeInTheDocument();
    for (const gone of ['Inbox', 'Recent', 'Manual', 'Security']) expect(screen.queryByText(gone)).not.toBeInTheDocument();

    openFolder('Algorithms');
    expect(listed()).toEqual(['Heap']);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Courses' }));
    expect(listed()).toEqual(['Algorithms']);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Files' }));
    expect(listed()).toEqual(['Unsorted', 'Courses', 'Security']);

    openFolder('Security');
    expect(listed()).toEqual([]);
    expect(screen.getByText('Nothing in this folder yet.')).toBeInTheDocument();
  });

  it('goes up when the open folder is trashed from its name, and to the top level when it disappears', async () => {
    const onTrashItem = vi.fn().mockResolvedValue(undefined);
    const view = renderNav({ entries, onTrashItem });
    openFolder('Courses'); openFolder('Algorithms');
    fireEvent.contextMenu(screen.getByRole('heading', { name: 'Algorithms' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    expect(await screen.findByRole('heading', { name: 'Courses' })).toBeInTheDocument();
    view.rerender(<FlowNavigator {...navProps({ entries: entries.filter((entry) => entry.id > 2) })} />);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(listed()).toContain('Security');
  });

  it('opens a folder picked in search once: later changes to the folders do not bring you back to it', () => {
    const view = renderNav({ entries, revealFolderId: 2, revealRequestId: 1 });
    expect(screen.getByRole('heading', { name: 'Algorithms' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Courses' }));
    view.rerender(<FlowNavigator {...navProps({ entries: [...entries], revealFolderId: 2, revealRequestId: 1 })} />);
    expect(screen.getByRole('heading', { name: 'Courses' })).toBeInTheDocument();
    view.rerender(<FlowNavigator {...navProps({ entries, revealFolderId: 2, revealRequestId: 2 })} />);
    expect(screen.getByRole('heading', { name: 'Algorithms' })).toBeInTheDocument();
  });
});

describe('FlowNavigator: uncluttered rows', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each([false, true])('does not show duplicate names or action buttons (clipped: %s)', (clipped) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(clipped ? 200 : 120);
    renderNav({
      entries: [folder(1, 'Folder name', null), { id: 2, parent_id: 1, name: 'Concept name', entry_type: 'concept', concept_id: 7, sort_order: 0 }],
      flowcharts: [flowchart(3, 'Flowchart name', 1)],
    });
    for (const name of ['Folder name', 'Concept name', 'Flowchart name']) {
      if (name === 'Concept name') openFolder('Folder name');
      const item = screen.getByRole('treeitem', { name });
      const entry = item.querySelector(':scope > .flow-nav-entry');
      fireEvent.mouseEnter(entry!);
      act(() => item.focus());
      expect(item).toHaveFocus();
      expect(entry).not.toHaveAttribute('data-fullname');
      expect(entry).not.toHaveAttribute('data-truncated');
      expect(within(item).getByRole('button', { name })).not.toHaveAttribute('title');
    }
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument();
  });

  it.each(['folder', 'flowchart'] as const)('keeps organization actions accessible by right click and keyboard for a %s', (kind) => {
    renderNav({ entries: [folder(1, 'Folder', null)], flowcharts: [flowchart(2, 'Diagram', null)], onRenameItem: vi.fn(), onMoveTo: vi.fn(), onTrashItem: vi.fn() });
    const name = kind === 'folder' ? 'Folder' : 'Diagram';
    fireEvent.contextMenu(screen.getByRole('button', { name }));
    for (const action of ['Rename', 'Move to…', 'Move to Trash']) expect(screen.getByRole('menuitem', { name: action })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    const item = screen.getByRole('treeitem', { name });
    act(() => item.focus());
    fireEvent.keyDown(item, { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(item, { key: 'ContextMenu' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    expect(screen.getByRole('dialog', { name: 'Move to' })).toBeInTheDocument();
  });

  it.each(['folder', 'flowchart'] as const)('moves a %s straight to Trash without a confirmation dialog', async (kind) => {
    const onTrashItem = vi.fn().mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderNav({ entries: [folder(1, 'Folder', null)], flowcharts: [flowchart(2, 'Diagram', null)], onTrashItem });
    fireEvent.contextMenu(screen.getByRole('button', { name: kind === 'folder' ? 'Folder' : 'Diagram' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    await waitFor(() => expect(onTrashItem).toHaveBeenCalledOnce());
    expect(onTrashItem).toHaveBeenCalledWith({ kind, id: kind === 'folder' ? 1 : 2, name: kind === 'folder' ? 'Folder' : 'Diagram' });
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reports failed Trash requests and allows retrying without losing the item', async () => {
    const onTrashItem = vi.fn().mockRejectedValueOnce(new Error('Trash failed')).mockResolvedValue(undefined);
    renderNav({ entries: [folder(1, 'Folder', null)], onTrashItem });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Folder' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Trash failed');
    expect(screen.getByRole('treeitem', { name: 'Folder' })).toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Folder' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    await waitFor(() => expect(onTrashItem).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('prevents duplicate Trash requests while the first request is pending', async () => {
    let finish!: () => void;
    const onTrashItem = vi.fn().mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    renderNav({ entries: [folder(1, 'Folder', null)], onTrashItem });
    for (let i = 0; i < 2; i++) {
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Folder' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    }
    expect(onTrashItem).toHaveBeenCalledOnce();
    await act(async () => finish());
  });
});

// --- drag and drop ---------------------------------------------------------------------------------------------------

const transfer = () => ({ effectAllowed: 'none', dropEffect: 'none', setData: vi.fn(), getData: vi.fn() });

describe('concept organization menus', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('uses the shared concept id, not the folder-entry id, and never offers folder creation', async () => {
    const onTrashConcept = vi.fn().mockResolvedValue(undefined);
    renderNav({ entries: [folder(1, 'Folder', null), { id: 42, parent_id: 1, name: 'Concept file', entry_type: 'concept', concept_id: 7, sort_order: 0 }], onTrashConcept });
    openFolder('Folder');
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Concept file' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Move to Trash']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    await waitFor(() => expect(onTrashConcept).toHaveBeenCalledWith(7));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const file = screen.getByRole('treeitem', { name: 'Concept file' });
    fireEvent.keyDown(file, { key: 'F10', shiftKey: true });
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
  });

  it.each(['file'])('offers Rename and Move to for a concept %s, using the shared id and chosen file', async (source) => {
    const onRenameItem = vi.fn().mockResolvedValue(undefined), onMoveTo = vi.fn().mockResolvedValue(undefined);
    renderNav({ entries: [folder(1, 'Folder', null), folder(2, 'Destination', null), { id: 42, parent_id: 1, name: 'Shared', entry_type: 'concept', concept_id: 7, sort_order: 0 }], concepts: [{ id: 7, name: 'Shared' } as Concept], onRenameItem, onMoveTo, onTrashConcept: vi.fn() });
    openFolder('Folder');
    const target = screen.getAllByRole('button', { name: 'Shared' }).find((button) => source === 'file' ? button.classList.contains('flow-nav-concept') : !button.classList.contains('flow-nav-concept'))!;
    fireEvent.contextMenu(target);
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Rename', 'Move to…', 'Move to Trash']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Renamed' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(onRenameItem).toHaveBeenCalledWith(expect.objectContaining({ kind: 'concept', id: 7 }), 'Renamed'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.contextMenu(target);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    expect(screen.getByRole('combobox', { name: 'Destination folder' })).toHaveValue('1');
    fireEvent.change(screen.getByRole('combobox', { name: 'Destination folder' }), { target: { value: '2' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move to' }));
    await waitFor(() => expect(onMoveTo).toHaveBeenCalledWith(expect.objectContaining({ kind: 'concept', id: 7 }), 2, 42));
  });

  it('keeps root-level concept files visible, focusable, and renameable by F2', () => {
    renderNav({ entries: [{ id: 42, parent_id: null, name: 'Root concept', entry_type: 'concept', concept_id: 7, sort_order: 0 }], onRenameItem: vi.fn() });
    const item = screen.getByRole('treeitem', { name: 'Root concept' });
    expect(item).toHaveAttribute('tabindex', '0');
    expect(screen.getByText('Inbox')).toBeInTheDocument(); // unsorted things are listed under the Inbox heading
    expect(screen.queryByText('No flowcharts yet.')).not.toBeInTheDocument();
    fireEvent.keyDown(item, { key: 'F2' });
    expect(screen.getByRole('dialog', { name: 'Rename' })).toBeInTheDocument();
  });
});

describe('approved sidebar controls', () => {
  afterEach(() => { cleanup(); localStorage.removeItem('semanticStudy.sidebarWidth'); vi.unstubAllGlobals(); });
  it('resizes by keyboard, persists the width, and reserves 320px for the canvas', () => {
    vi.stubGlobal('innerWidth', 1100);
    const view = renderNav();
    const separator = screen.getByRole('separator', { name: 'Resize sidebar' });
    expect(screen.getByTestId('flow-navigator')).toHaveStyle({ width: '236px' });
    fireEvent.keyDown(separator, { key: 'End' });
    expect(separator).toHaveAttribute('aria-valuenow', '420');
    expect(localStorage.getItem('semanticStudy.sidebarWidth')).toBe('420');
    view.unmount(); renderNav();
    expect(screen.getByTestId('flow-navigator')).toHaveStyle({ width: '420px' });
    vi.stubGlobal('innerWidth', 600); fireEvent(window, new Event('resize'));
    expect(screen.getByRole('separator')).toHaveAttribute('aria-valuemax', '280');
    expect(screen.getByTestId('flow-navigator')).toHaveStyle({ width: '280px' });
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'Home' });
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowLeft' });
    expect(screen.getByTestId('flow-navigator')).toHaveStyle({ width: '180px' });
    vi.stubGlobal('innerWidth', 390); fireEvent(window, new Event('resize'));
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    expect(screen.getByTestId('flow-navigator')).toHaveStyle({ width: '190px' });
  });

  it('supports pointer/touch resizing with the same limits', () => {
    vi.stubGlobal('innerWidth', 1000); vi.stubGlobal('PointerEvent', MouseEvent);
    renderNav();
    fireEvent.pointerDown(screen.getByRole('separator'), { clientX: 236, pointerType: 'touch' });
    fireEvent.pointerMove(window, { clientX: 450, pointerType: 'touch' });
    fireEvent.pointerUp(window);
    expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '420');
  });

  it('uses the folder shown for the plus menu without including row actions', () => {
    const onRequestCreation = vi.fn();
    renderNav({ entries: [folder(1, 'Security', null)], onRequestCreation, onRenameItem: vi.fn(), onMoveTo: vi.fn(), onTrashItem: vi.fn() });
    openFolder('Security');
    fireEvent.click(screen.getByRole('button', { name: 'New item' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['New folder']);
    expect(screen.getByRole('menuitem', { name: 'New folder' })).toHaveFocus();
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder' }));
    expect(onRequestCreation).toHaveBeenCalledWith({ kind: 'folder', parentId: 1 });
  });

  it('creates at the top level when the inline destination is changed', async () => {
    vi.mocked(api.createKnowledgeEntry).mockResolvedValue(folder(8, 'New root', null));
    const onEntryCreated = vi.fn();
    renderNav({ entries: [folder(1, 'Security', null)], creationRequest: { kind: 'folder', parentId: 1 }, allowCreationRoot: true, onEntryCreated });
    expect(screen.getByLabelText('Creation destination')).toHaveValue('1');
    fireEvent.change(screen.getByLabelText('Creation destination'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'New root' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
    await waitFor(() => expect(onEntryCreated).toHaveBeenCalledWith(expect.objectContaining({ parent_id: null })));
    expect(api.createKnowledgeEntry).toHaveBeenCalledWith({ name: 'New root', parent_id: null });
  });

  it('opens folders and goes back up from the keyboard, taking the focus along', () => {
    const entries = [folder(1, 'Other', null), folder(2, 'Security', null, 1), folder(3, 'Nested', 2)];
    renderNav({ entries, flowcharts: [flowchart(7, 'Diagram', 3)], onRenameItem: vi.fn() });
    const press = (key: string, extra = {}) => fireEvent.keyDown(document.activeElement!, { key, ...extra });
    act(() => screen.getByRole('treeitem', { name: 'Other' }).focus());
    press('ArrowDown');
    expect(screen.getByRole('treeitem', { name: 'Security' })).toHaveFocus();
    press('ArrowRight');
    expect(screen.getByRole('treeitem', { name: 'Nested' })).toHaveFocus();
    press('Enter');
    expect(screen.getByRole('treeitem', { name: 'Diagram' })).toHaveFocus();
    press('ArrowLeft');
    expect(screen.getByRole('treeitem', { name: 'Nested' })).toHaveFocus();
    press('F10', { shiftKey: true });
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    act(() => screen.getByRole('treeitem', { name: 'Nested' }).focus());
    press('ArrowLeft');
    expect(screen.getByRole('treeitem', { name: 'Security' })).toHaveFocus();
    press('ArrowLeft'); // already at the top
    expect(listed()).toEqual(['Other', 'Security']);
    act(() => screen.getByRole('treeitem', { name: 'Other' }).focus());
    press('ArrowRight'); // nothing in it: the way back has the focus
    expect(screen.getByRole('button', { name: 'Back to Files' })).toHaveFocus();
  });

  it('appends concept files in saved order and counts distinct concepts in the subtree', () => {
    const entries: KnowledgeEntry[] = [folder(1, 'Project', null), folder(2, 'Child', 1),
      { id: 3, parent_id: 1, name: 'Second file', entry_type: 'concept', concept_id: 7, sort_order: 2 },
      { id: 4, parent_id: 1, name: 'First file', entry_type: 'concept', concept_id: 7, sort_order: 1 },
      { id: 5, parent_id: 2, name: 'Unique', entry_type: 'concept', concept_id: 8, sort_order: 0 }];
    const onSelectConcept = vi.fn();
    renderNav({ entries, flowcharts: [flowchart(1, 'One chart', 2)], onSelectConcept, onMoveItem: vi.fn() });
    const root = screen.getByRole('treeitem', { name: 'Project' });
    expect(root).toHaveAttribute('aria-description', '1 flowcharts and 2 concepts including subfolders');
    openFolder('Project');
    expect(listed()).toEqual(['Child', 'First file', 'Second file']);
    const file = screen.getByRole('button', { name: 'First file' });
    expect(file).not.toHaveAttribute('draggable');
    fireEvent.click(file); expect(onSelectConcept).toHaveBeenCalledWith(7);
    expect(screen.getByRole('treeitem', { name: 'First file' }).querySelector('.flow-nav-more')).toBeNull();
  });
});

/** jsdom lays nothing out, so a row gets a fake 20px-tall box and the pointer a position inside it. */
function dragEvent(type: 'dragOver' | 'drop', target: HTMLElement, dataTransfer: object, offsetY?: number) {
  const event = createEvent[type](target, { dataTransfer });
  if (offsetY !== undefined) {
    target.getBoundingClientRect = () => ({ top: 0, bottom: 20, left: 0, right: 200, width: 200, height: 20, x: 0, y: 0, toJSON: () => ({}) });
    Object.defineProperty(event, 'clientY', { value: offsetY });
  }
  return event;
}

/** Hovers `target` while dragging `source`. Returns true when the target accepted the drag (preventDefault). */
function dragOver(source: HTMLElement, target: HTMLElement, offsetY?: number) {
  const dataTransfer = transfer();
  fireEvent.dragStart(source, { dataTransfer });
  return !fireEvent(target, dragEvent('dragOver', target, dataTransfer, offsetY));
}

function dragAndDrop(source: HTMLElement, target: HTMLElement, offsetY?: number) {
  const accepted = dragOver(source, target, offsetY);
  // A browser only fires drop on a target that accepted the dragover.
  if (accepted) fireEvent(target, dragEvent('drop', target, transfer(), offsetY));
  fireEvent.dragEnd(source);
  return accepted;
}

const row = (name: string | RegExp) => screen.getByRole('button', { name });

describe('FlowNavigator: drag-and-drop organization', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('dragging a flowchart onto a folder asks to move it into that folder', () => {
    const onMoveItem = vi.fn();
    renderNav({ entries: [folder(1, 'Algorithms', null)], flowcharts: [flowchart(7, 'Dijkstra', null)], onMoveItem });
    expect(dragAndDrop(row(/Dijkstra/), row('Algorithms'))).toBe(true);
    expect(onMoveItem).toHaveBeenCalledTimes(1);
    expect(onMoveItem).toHaveBeenCalledWith({ kind: 'flowchart', id: 7, folderId: 1, position: null });
  });

  it('dragging a flowchart to the root target asks to take it out of its folder', () => {
    const onMoveItem = vi.fn();
    renderNav({ entries: [folder(1, 'Algorithms', null)], flowcharts: [flowchart(7, 'Dijkstra', 1)], onMoveItem });
    openFolder('Algorithms');
    expect(screen.queryByTestId('flow-nav-root-drop')).not.toBeInTheDocument(); // only while dragging

    fireEvent.dragStart(row(/Dijkstra/), { dataTransfer: transfer() });
    const root = screen.getByTestId('flow-nav-root-drop');
    expect(root).toHaveTextContent('Top level');
    expect(fireEvent(root, dragEvent('dragOver', root, transfer()))).toBe(false); // accepted
    expect(root).toHaveClass('flow-nav-drop-into');
    fireEvent(root, dragEvent('drop', root, transfer()));

    expect(onMoveItem).toHaveBeenCalledWith({ kind: 'flowchart', id: 7, folderId: null, position: null });
    expect(screen.queryByTestId('flow-nav-root-drop')).not.toBeInTheDocument();
  });

  it('dragging a folder onto another folder nests it; onto the way back moves it up; empty space inside a folder does nothing', () => {
    const onMoveItem = vi.fn();
    renderNav({ entries: [folder(1, 'Algorithms', null), folder(2, 'Security', null, 1), folder(3, 'Sorting', 1)], onMoveItem });

    dragAndDrop(row('Security'), row('Algorithms'));
    expect(onMoveItem).toHaveBeenLastCalledWith({ kind: 'folder', id: 2, parentId: 1, position: null });

    openFolder('Algorithms');
    expect(dragAndDrop(row('Sorting'), screen.getByTestId('flow-nav-scroll'))).toBe(false);
    expect(onMoveItem).toHaveBeenCalledTimes(1);
    dragAndDrop(row('Sorting'), row('Back to Files'));
    expect(onMoveItem).toHaveBeenLastCalledWith({ kind: 'folder', id: 3, parentId: null, position: null });
    expect(screen.getByRole('heading', { name: 'Algorithms' })).toBeInTheDocument(); // you stay where you are
  });

  it('reorders siblings with an insertion indicator on the edge of the hovered row', () => {
    const onMoveItem = vi.fn();
    const entries = [folder(1, 'One', null, 0), folder(2, 'Two', null, 1), folder(3, 'Three', null, 2)];
    const flowcharts = [flowchart(7, 'First', 1, 0), flowchart(8, 'Second', 1, 1), flowchart(9, 'Third', 1, 2)];
    renderNav({ entries, flowcharts, onMoveItem });

    expect(dragOver(row('Three'), row('One'), 2)).toBe(true); // top edge of "One"
    expect(row('One')).toHaveClass('flow-nav-drop-before');
    fireEvent(row('One'), dragEvent('drop', row('One'), transfer(), 2));
    expect(onMoveItem).toHaveBeenLastCalledWith({ kind: 'folder', id: 3, parentId: null, position: 0 });

    expect(dragOver(row('One'), row('Two'), 18)).toBe(true); // bottom edge of "Two"
    expect(row('Two')).toHaveClass('flow-nav-drop-after');
    fireEvent(row('Two'), dragEvent('drop', row('Two'), transfer(), 18));
    expect(onMoveItem).toHaveBeenLastCalledWith({ kind: 'folder', id: 1, parentId: null, position: 1 });

    openFolder('One');
    dragAndDrop(row(/First/), row(/Third/), 15); // lower half
    expect(onMoveItem).toHaveBeenLastCalledWith({ kind: 'flowchart', id: 7, folderId: 1, position: 2 });
    dragAndDrop(row(/Third/), row(/First/), 5); // upper half
    expect(onMoveItem).toHaveBeenLastCalledWith({ kind: 'flowchart', id: 9, folderId: 1, position: 0 });
  });

  it('marks the dragged row and the valid target while dragging, and clears both when the drag ends', () => {
    renderNav({ entries: [folder(1, 'Algorithms', null)], flowcharts: [flowchart(7, 'Dijkstra', null)], onMoveItem: vi.fn() });
    expect(row(/Dijkstra/)).toHaveAttribute('draggable', 'true');

    expect(dragOver(row(/Dijkstra/), row('Algorithms'))).toBe(true);
    expect(row(/Dijkstra/)).toHaveClass('flow-nav-dragging');
    expect(row('Algorithms')).toHaveClass('flow-nav-drop-into');

    fireEvent.dragLeave(row('Algorithms'));
    expect(row('Algorithms')).not.toHaveClass('flow-nav-drop-into');

    fireEvent.dragEnd(row(/Dijkstra/));
    expect(row(/Dijkstra/)).not.toHaveClass('flow-nav-dragging');
    expect(screen.queryByTestId('flow-nav-root-drop')).not.toBeInTheDocument();
  });

  it('refuses a folder dropped onto itself or onto a flowchart, and shows it as invalid', () => {
    const onMoveItem = vi.fn();
    renderNav({ entries: [folder(1, 'Algorithms', null), folder(2, 'Sorting', 1)], flowcharts: [flowchart(7, 'Dijkstra', null)], onMoveItem });

    expect(dragOver(row('Algorithms'), row(/Dijkstra/))).toBe(false); // not accepted: the browser shows "not allowed"
    expect(row(/Dijkstra/)).toHaveClass('flow-nav-drop-invalid');
    fireEvent.dragEnd(row('Algorithms'));
    expect(row(/Dijkstra/)).not.toHaveClass('flow-nav-drop-invalid');

    expect(dragAndDrop(row('Algorithms'), row(/Dijkstra/))).toBe(false);
    expect(dragAndDrop(row('Algorithms'), row('Algorithms'))).toBe(false);
    expect(onMoveItem).not.toHaveBeenCalled();
  });

  it('does nothing when an item is dropped where it already is', () => {
    const onMoveItem = vi.fn();
    renderNav({ entries: [folder(1, 'Algorithms', null)], flowcharts: [flowchart(7, 'Dijkstra', null)], onMoveItem });
    const background = screen.getByTestId('flow-nav-scroll');
    expect(dragAndDrop(row(/Dijkstra/), background)).toBe(false);
    expect(background).not.toHaveClass('flow-nav-drop-invalid');
    expect(onMoveItem).not.toHaveBeenCalled();
  });

  it('a drag never opens the item, and clicks, context menus and opening folders keep working afterwards', () => {
    const onOpenFlowchart = vi.fn();
    const onMoveItem = vi.fn();
    renderNav({
      entries: [folder(1, 'Algorithms', null), folder(2, 'Sorting', 1)],
      flowcharts: [flowchart(7, 'Dijkstra', null)],
      onOpenFlowchart,
      onMoveItem,
    });

    dragAndDrop(row(/Dijkstra/), row('Algorithms'));
    expect(onMoveItem).toHaveBeenCalledTimes(1);
    expect(onOpenFlowchart).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument(); // the drop didn't open the folder

    fireEvent.click(row(/Dijkstra/));
    expect(onOpenFlowchart).toHaveBeenCalledWith(7);

    openFolder('Algorithms');
    expect(listed()).toEqual(['Sorting']);
    openFolder('Back to Files');

    fireEvent.contextMenu(row('Algorithms'));
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'New folder' })).toBeInTheDocument();
    fireEvent.dragStart(row(/Dijkstra/), { dataTransfer: transfer() }); // starting a drag dismisses an open menu
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('drops on the way back go into the folder above, wherever on it they land', () => {
    const onMoveItem = vi.fn();
    renderNav({ entries: [folder(1, 'Courses', null), folder(2, 'Algorithms', 1)], flowcharts: [flowchart(7, 'Dijkstra', 2)], onMoveItem });
    openFolder('Courses'); openFolder('Algorithms');
    expect(dragAndDrop(row(/Dijkstra/), row('Back to Courses'), 1)).toBe(true);
    expect(onMoveItem).toHaveBeenCalledWith({ kind: 'flowchart', id: 7, folderId: 1, position: null });
  });

  it('rows are not draggable while a move is being saved, or when moving is not wired up', () => {
    const props = { entries: [folder(1, 'Algorithms', null)], flowcharts: [flowchart(7, 'Dijkstra', null)] };
    const { rerender } = renderNav({ ...props, onMoveItem: vi.fn(), moveDisabled: true });
    expect(row(/Dijkstra/)).toHaveAttribute('draggable', 'false');
    expect(row('Algorithms')).toHaveAttribute('draggable', 'false');

    rerender(<FlowNavigator {...navProps(props)} />);
    expect(row(/Dijkstra/)).toHaveAttribute('draggable', 'false');
  });

  it('orders flowcharts by their saved position', () => {
    const tree = buildFolderTree([folder(1, 'Algorithms', null)], [flowchart(7, 'Later', 1, 1), flowchart(8, 'Earlier', 1, 0), flowchart(9, 'Loose', null, 0)]);
    expect(tree.folders[0].flowcharts.map((item) => item.name)).toEqual(['Earlier', 'Later']);
    expect(tree.unfiled.map((item) => item.name)).toEqual(['Loose']);
  });
});

describe('FlowNavigator: renders the real persisted folder hierarchy', () => {
  afterEach(cleanup);

  it('renders a 3-level chain of folders even when every level is empty', () => {
    const entries = [folder(1, 'A', null), folder(2, 'B', 1), folder(3, 'C', 2)];
    renderNav({ entries });
    for (const name of ['A', 'B', 'C']) {
      expect(listed()).toEqual([name]);
      openFolder(name);
    }
  });

  it('buildFolderTree keeps every folder regardless of content, so it survives a refresh unchanged', () => {
    const entries = [folder(1, 'A', null), folder(2, 'B', 1)];
    const tree = buildFolderTree(entries, []);
    expect(tree.folders.map((node) => node.entry.name)).toEqual(['A']);
    expect(tree.folders[0].children.map((node) => node.entry.name)).toEqual(['B']);
  });
});

describe('FlowNavigator: inline creation forms', () => {
  afterEach(cleanup);

  it('shows the New folder form inside the targeted folder, with no folder dropdown', () => {
    const entries = [folder(1, 'Algorithms', null), folder(2, 'Security', null)];
    renderNav({ entries, creationRequest: { kind: 'folder', parentId: 1 } });
    const panel = screen.getByRole('group', { name: 'New folder' });
    expect(within(panel).getByText('In Algorithms')).toBeInTheDocument();
    expect(within(panel).queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Algorithms' })).toBeInTheDocument();
  });

  it('renders the New folder form at the top level with "At the top level" context', () => {
    renderNav({ creationRequest: { kind: 'folder', parentId: null } });
    const panel = screen.getByRole('group', { name: 'New folder' });
    expect(within(panel).getByText('At the top level')).toBeInTheDocument();
  });

  it('opens a nested folder when something is to be made in it, and leaves you there afterwards', () => {
    const entries = [folder(1, 'Algorithms', null), folder(2, 'Sorting', 1)];
    const { rerender } = renderNav({ entries });
    rerender(<FlowNavigator {...navProps({ entries, creationRequest: { kind: 'folder', parentId: 2 } })} />);
    expect(screen.getByRole('heading', { name: 'Sorting' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'New folder' })).toBeInTheDocument();
    rerender(<FlowNavigator {...navProps({ entries: [...entries] })} />);
    expect(screen.getByRole('heading', { name: 'Sorting' })).toBeInTheDocument();
  });
});
