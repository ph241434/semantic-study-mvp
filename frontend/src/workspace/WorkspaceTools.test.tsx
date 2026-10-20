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

  it('opens search globally and leaves text undo to the browser', () => {
    const onSearch = vi.fn();
    render(<><WorkspaceToolbar onSearch={onSearch} onTrash={vi.fn()} /><input aria-label="Editing" /></>);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(onSearch).toHaveBeenCalledTimes(2);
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
});
