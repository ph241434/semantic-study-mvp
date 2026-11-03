import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Concept, NoteBlock, NoteDetail } from '../types';

vi.mock('../api/client', () => ({ api: { updateNote: vi.fn() } }));

import { api } from '../api/client';
import { recordHistory } from '../workspace/history';
import { NoteEditor } from './NoteEditor';

const concepts = [{ id: 7, name: 'Priority queue' }, { id: 9, name: 'Heap' }] as Concept[];
const note = (blocks: NoteBlock[] = []): NoteDetail => ({ id: 3, name: 'Shortest paths', folder_id: null, sort_order: 0, created_at: '', updated_at: '', blocks });
const block = (id: string, text: string, depth = 0, collapsed = false): NoteBlock => ({ id, text, depth, collapsed });

const bullets = () => screen.getAllByTestId('note-block');
const input = () => screen.getByRole('textbox', { name: 'Bullet text' }) as HTMLTextAreaElement;
const savedBlocks = () => vi.mocked(api.updateNote).mock.calls.at(-1)?.[1].blocks;
const flush = () => act(() => { vi.advanceTimersByTime(700); });

function setup(blocks: NoteBlock[] = [], extra: Partial<Parameters<typeof NoteEditor>[0]> = {}) {
  const props = { note: note(blocks), concepts, onRename: vi.fn(async () => undefined), onOpenConcept: vi.fn(), onError: vi.fn(), ...extra };
  return { ...render(<NoteEditor {...props} />), props };
}

function type(value: string) {
  fireEvent.change(input(), { target: { value } });
}

describe('NoteEditor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(api.updateNote).mockImplementation(async () => note());
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

  it('starts an empty note with one bullet, then Enter and Tab build a nested outline that saves itself', async () => {
    setup();
    expect(screen.getByText(/Start typing/)).toBeInTheDocument();
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Graph search');
    fireEvent.keyDown(input(), { key: 'Enter' });
    type('Relax each edge');
    fireEvent.keyDown(input(), { key: 'Tab' });
    expect(bullets().map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2']);

    expect(api.updateNote).not.toHaveBeenCalled(); // waits for a pause in typing
    await flush();
    expect(api.updateNote).toHaveBeenCalledTimes(1);
    expect(savedBlocks()?.map(({ text, depth }) => [text, depth])).toEqual([['Graph search', 0], ['Relax each edge', 1]]);

    fireEvent.keyDown(input(), { key: 'Tab', shiftKey: true });
    expect(bullets().map((item) => item.getAttribute('aria-level'))).toEqual(['1', '1']);
  });

  it('does not save an untouched empty note', async () => {
    const { unmount } = setup();
    await flush();
    unmount();
    expect(api.updateNote).not.toHaveBeenCalled();
  });

  it('links concepts with [[, stores them by id, and opens them from the chip', async () => {
    const { props } = setup([block('a', '')]);
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Pop the [[pri');
    const picker = screen.getByRole('listbox', { name: 'Link a concept' });
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Priority queue']);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input()).toHaveValue('Pop the [[Priority queue]]');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.blur(input());
    await flush();
    expect(savedBlocks()?.[0].text).toBe('Pop the [[c:7]]');
    fireEvent.click(screen.getByRole('button', { name: 'Priority queue' }));
    expect(props.onOpenConcept).toHaveBeenCalledWith(7);
  });

  it('shows bold and italic, and Ctrl+B wraps the selection', () => {
    setup([block('a', 'A **greedy** *idea*'), block('b', 'make bold')]);
    expect(screen.getByText('greedy').tagName).toBe('STRONG');
    expect(screen.getByText('idea').tagName).toBe('EM');

    fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
    input().setSelectionRange(5, 9);
    fireEvent.keyDown(input(), { key: 'b', ctrlKey: true });
    expect(input()).toHaveValue('make **bold**');
  });

  it('collapses a branch and keeps it collapsed in the saved outline', async () => {
    setup([block('a', 'Parent'), block('b', 'Child', 1), block('c', 'Next')]);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(bullets().map((item) => item.textContent)).toEqual(['Parent', 'Next']);
    await flush();
    expect(savedBlocks()?.[0].collapsed).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(bullets()).toHaveLength(3);
  });

  it('Backspace at the start removes an empty bullet or joins the bullet above', () => {
    setup([block('a', 'First'), block('b', 'second'), block('c', '')]);
    fireEvent.mouseDown(bullets()[2].querySelector('.note-text')!);
    fireEvent.keyDown(input(), { key: 'Backspace' });
    expect(bullets()).toHaveLength(2);
    expect(input()).toHaveValue('second'); // the cursor moved up to the end of the bullet above
    input().setSelectionRange(0, 0);
    fireEvent.keyDown(input(), { key: 'Backspace' });
    expect(bullets()).toHaveLength(1);
    expect(input()).toHaveValue('Firstsecond');
    expect(input().selectionStart).toBe(5);
  });

  it('groups every save in one editing session into a single Undo step', async () => {
    vi.mocked(api.updateNote).mockImplementation(async () => {
      recordHistory({ id: 55, label: 'Edit note', changes: { entries: false, flowcharts: false, diagram_ids: [], notes: true } });
      return note();
    });
    setup([block('a', 'One')]);
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('One two');
    await flush();
    type('One two three');
    await flush();
    expect(vi.mocked(api.updateNote).mock.calls.map((call) => call[2])).toEqual([undefined, 55]);

    fireEvent.blur(screen.getByTestId('note-editor'), { relatedTarget: document.body });
    type('One two three four');
    await flush();
    expect(vi.mocked(api.updateNote).mock.calls.at(-1)?.[2]).toBeUndefined(); // a new session starts a new step
  });

  it('renames the note from its title', async () => {
    const { props } = setup([block('a', 'Body')]);
    const title = screen.getByRole('textbox', { name: 'Note title' });
    fireEvent.change(title, { target: { value: '  Dijkstra  ' } });
    fireEvent.keyDown(title, { key: 'Enter' });
    expect(props.onRename).toHaveBeenCalledWith('Dijkstra');
    expect(input()).toHaveValue('Body');
  });
});
