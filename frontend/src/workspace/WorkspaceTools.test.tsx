import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSearchResult } from '../types';

vi.mock('../api/client', () => ({ api: { workspaceSearch: vi.fn(), trash: vi.fn(), restoreTrash: vi.fn(), replayWorkspace: vi.fn() } }));
import { api } from '../api/client';
import { WorkspaceSearch, WorkspaceToolbar, WorkspaceTrash } from './WorkspaceTools';
import { ItemDialog } from './ItemDialogs';

const result = (title: string, kind: WorkspaceSearchResult['kind'] = 'node'): WorkspaceSearchResult => ({ id: 5, kind, title, path: [{ id: 1, name: 'Security' }], flowchart_id: 8, node_id: 5 });
beforeEach(() => vi.clearAllMocks());
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('workspace search and accessible dialogs', () => {
  it('debounces, cancels stale responses, and selects the correct result with the keyboard', async () => {
    vi.useFakeTimers();
    let first!: (value: WorkspaceSearchResult[]) => void;
    let second!: (value: WorkspaceSearchResult[]) => void;
    vi.mocked(api.workspaceSearch).mockReturnValueOnce(new Promise((resolve) => { first = resolve; })).mockReturnValueOnce(new Promise((resolve) => { second = resolve; }));
    const onSelect = vi.fn(), onClose = vi.fn();
    render(<WorkspaceSearch onSelect={onSelect} onClose={onClose} />);
    const input = screen.getByRole('combobox');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'old' } });
    await act(async () => vi.advanceTimersByTime(200));
    const signal = vi.mocked(api.workspaceSearch).mock.calls[0][1];
    fireEvent.change(input, { target: { value: 'new' } });
    expect(signal?.aborted).toBe(true);
    await act(async () => vi.advanceTimersByTime(200));
    await act(async () => { second([result('New node')]); });
    await act(async () => { first([result('Stale node')]); });
    expect(screen.queryByText('Stale node')).not.toBeInTheDocument();
    expect(screen.getByRole('option')).toHaveTextContent('Step · Security');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith(result('New node'));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('puts journal notes on the left and everything in the files on the right, and arrows move between them', async () => {
    vi.useFakeTimers();
    const daily: WorkspaceSearchResult = { id: 3, kind: 'note', title: '11/4/2026', path: [], note_id: 3, journal: true, journal_date: '2026-11-04' };
    const general: WorkspaceSearchResult = { id: 4, kind: 'note', title: '11/4/2026 3:42 PM', path: [], note_id: 4, journal: true, journal_date: null };
    const filed: WorkspaceSearchResult = { id: 6, kind: 'note', title: 'Filed', path: [{ id: 1, name: 'Security' }], note_id: 6, journal: false };
    vi.mocked(api.workspaceSearch).mockResolvedValue([filed, daily, result('A step'), general]);
    const onSelect = vi.fn();
    render(<WorkspaceSearch onSelect={onSelect} onClose={vi.fn()} />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: '11' } });
    await act(async () => vi.advanceTimersByTime(200));
    const journal = screen.getByRole('group', { name: 'Journal' });
    const files = screen.getByRole('group', { name: 'Files' });
    expect(within(journal).getAllByRole('option').map((item) => item.textContent)).toEqual(['11/4/2026Daily note', '11/4/2026 3:42 PMGeneral note']);
    expect(within(files).getAllByRole('option').map((item) => item.querySelector('strong')?.textContent)).toEqual(['Filed', 'A step']);
    expect(within(journal).getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(within(journal).getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    (input as HTMLInputElement).setSelectionRange(2, 2);
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    expect(within(files).getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith(daily);
  });

  it('opens search globally and leaves text undo to the browser', () => {
    const onSearch = vi.fn();
    render(<><WorkspaceToolbar onSearch={onSearch} /><input aria-label="Editing" /></>);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(onSearch).toHaveBeenCalledTimes(2);
    // The shortcut is shown on the search button itself.
    const search = screen.getByRole('button', { name: 'Search workspace' });
    expect(search).toHaveAttribute('title', 'Search everything (Ctrl K)');
    expect(search).toHaveTextContent('Ctrl K');
    const input = screen.getByLabelText('Editing');
    expect(fireEvent.keyDown(input, { key: 'z', ctrlKey: true })).toBe(true);
    expect(api.replayWorkspace).not.toHaveBeenCalled();
  });

  it('traps dialog focus, closes on Escape, and restores the trigger', () => {
    const onClose = vi.fn();
    const { rerender } = render(<button>Trigger</button>);
    screen.getByText('Trigger').focus();
    rerender(<><button>Trigger</button><WorkspaceSearch onSelect={vi.fn()} onClose={onClose} /></>);
    const dialog = screen.getByRole('dialog');
    const close = within(dialog).getByRole('button');
    close.focus(); fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('combobox')).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    rerender(<button>Trigger</button>);
    expect(screen.getByText('Trigger')).toHaveFocus();
  });

  it('excludes the moved folder and descendants, allows root, and keeps failed moves open', async () => {
    const entries = [
      { id: 1, name: 'Parent', parent_id: null, entry_type: 'folder' as const, concept_id: null, sort_order: 0 },
      { id: 2, name: 'Child', parent_id: 1, entry_type: 'folder' as const, concept_id: null, sort_order: 0 },
      { id: 3, name: 'Elsewhere', parent_id: null, entry_type: 'folder' as const, concept_id: null, sort_order: 1 },
    ];
    const onMove = vi.fn().mockRejectedValue(new Error('Cycle rejected')), onClose = vi.fn();
    render(<ItemDialog mode="move" item={{ kind: 'folder', id: 1, name: 'Parent' }} entries={entries} onClose={onClose} onRename={vi.fn()} onMove={onMove} />);
    expect(screen.getAllByRole('option').map((item) => item.textContent)).toEqual(['Top level', 'Elsewhere']);
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    expect(onMove).toHaveBeenCalledWith(null);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cycle rejected');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows persistent Trash batches and reports root-fallback restoration', async () => {
    vi.mocked(api.trash).mockResolvedValueOnce([{ id: 9, kind: 'folder', name: 'Deleted project', deleted_at: '', counts: { flowcharts: 2, flow_nodes: 5 } }]).mockResolvedValue([]);
    vi.mocked(api.restoreTrash).mockResolvedValue({ notice: 'Restored to the top level.' });
    render(<WorkspaceTrash onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore Deleted project' }));
    await waitFor(() => expect(api.restoreTrash).toHaveBeenCalledWith(9));
    expect(await screen.findByText('Trash is empty')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Restored to the top level.');
  });

  it('lets the library choose which concept file to move without restricting valid folders', async () => {
    const entries = [
      { id: 1, name: 'First', parent_id: null, entry_type: 'folder' as const, concept_id: null, sort_order: 0 },
      { id: 2, name: 'Second', parent_id: null, entry_type: 'folder' as const, concept_id: null, sort_order: 1 },
      { id: 10, name: 'Shared', parent_id: 1, entry_type: 'concept' as const, concept_id: 1, sort_order: 0 },
      { id: 11, name: 'Shared', parent_id: 2, entry_type: 'concept' as const, concept_id: 1, sort_order: 0 },
    ];
    const onMove = vi.fn().mockResolvedValue(undefined);
    render(<ItemDialog mode="move" item={{ kind: 'concept', id: 1, name: 'Shared' }} entries={entries} onClose={vi.fn()} onRename={vi.fn()} onMove={onMove} />);
    expect(screen.getByRole('combobox', { name: 'File to move' })).toHaveValue('10');
    expect(within(screen.getByRole('combobox', { name: 'Destination folder' })).getAllByRole('option').map((item) => item.textContent)).toEqual(['Top level', 'First', 'Second']);
    fireEvent.change(screen.getByRole('combobox', { name: 'File to move' }), { target: { value: '11' } });
    expect(screen.getByRole('combobox', { name: 'Destination folder' })).toHaveValue('2');
    fireEvent.change(screen.getByRole('combobox', { name: 'Destination folder' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    await waitFor(() => expect(onMove).toHaveBeenCalledWith(null, 11));
  });

  it('files a library-only concept and keeps rejected renames open', async () => {
    const onMove = vi.fn().mockResolvedValue(undefined);
    const props = { item: { kind: 'concept' as const, id: 7, name: 'Unfiled' }, entries: [], onClose: vi.fn(), onRename: vi.fn().mockRejectedValue(new Error('Name already exists')), onMove };
    const view = render(<ItemDialog mode="move" {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    await waitFor(() => expect(onMove).toHaveBeenCalledWith(null, null));
    view.rerender(<ItemDialog mode="rename" {...props} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Taken' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Name already exists');
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Taken');
  });

  it('does not silently switch to another concept file if the originally selected file disappears', async () => {
    const onMove = vi.fn().mockRejectedValue(new Error('Concept file not found'));
    render(<ItemDialog mode="move" item={{ kind: 'concept', id: 7, name: 'Shared', entryId: 42 }} entries={[{ id: 43, name: 'Shared', entry_type: 'concept', concept_id: 7, parent_id: null, sort_order: 0 }]} onMove={onMove} onRename={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Concept file not found');
    expect(onMove).toHaveBeenCalledWith(null, 42);
  });
});
