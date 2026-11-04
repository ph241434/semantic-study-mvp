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

  it('reveals and highlights a bullet inside a collapsed branch without saving', async () => {
    const { unmount } = setup([block('a', 'Parent', 0, true), block('b', 'Hidden child', 1), block('c', 'Next')], { highlight: { blockId: 'b', requestId: 1 } });
    expect(screen.getByText('Hidden child').closest('[data-testid="note-block"]')).toHaveClass('note-block-flash');
    await flush();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText('Hidden child').closest('[data-testid="note-block"]')).not.toHaveClass('note-block-flash');

    // Folding the branch it opened only for viewing changes nothing either.
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(screen.queryByText('Hidden child')).not.toBeInTheDocument();
    fireEvent.blur(screen.getByTestId('note-editor'), { relatedTarget: document.body });
    await flush();
    unmount();
    expect(api.updateNote).not.toHaveBeenCalled();
  });

  it('creates a concept from the [[ picker with only its name, and links it', async () => {
    const createConcept = vi.fn(async (details: { name: string }) => ({ id: 30, name: details.name }) as Concept);
    setup([block('a', '')], { createConcept });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Compare with [[Bellman-Ford');
    const options = within(screen.getByRole('listbox', { name: 'Link a concept' })).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Create "Bellman-Ford"']);
    fireEvent.keyDown(input(), { key: 'Enter' });

    const popover = screen.getByRole('dialog', { name: 'New concept: Bellman-Ford' });
    expect(within(popover).getByRole('combobox', { name: 'Concept type' })).toHaveFocus();
    await act(async () => { fireEvent.keyDown(within(popover).getByRole('combobox', { name: 'Concept type' }), { key: 'Enter' }); });
    expect(createConcept).toHaveBeenCalledWith({ name: 'Bellman-Ford', concept_type: 'concept', description: '', relation: null });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await flush();
    expect(savedBlocks()?.[0].text).toBe('Compare with [[c:30]]');
  });

  it('offers close matches first and keeps the name as plain text on Esc', async () => {
    const createConcept = vi.fn();
    setup([block('a', '')], { createConcept });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Pop the [[priority queues');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(within(screen.getByRole('listbox')).getByRole('option', { selected: true })).toHaveTextContent('Create "priority queues"');
    fireEvent.keyDown(input(), { key: 'Enter' });

    const popover = screen.getByRole('dialog', { name: 'New concept: priority queues' });
    const match = within(popover).getByRole('button', { name: 'Priority queue' });
    expect(match).toHaveFocus();
    fireEvent.keyDown(popover, { key: 'Escape' });
    expect(createConcept).not.toHaveBeenCalled();
    expect(input()).toHaveValue('Pop the [[priority queues]]');

    // The unlinked name stays clickable: choosing the suggested match links the existing concept.
    fireEvent.blur(input());
    fireEvent.click(screen.getByRole('button', { name: 'priority queues' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Priority queue' }));
    await flush();
    expect(savedBlocks()?.[0].text).toBe('Pop the [[c:7]]');
  });

  it('shows relation bullets with their type and saves through the given save function', async () => {
    const save = vi.fn(async () => undefined);
    setup([block('a', 'uses:: [[c:9]] — for the frontier'), block('b', 'Plain')], { save });
    expect(bullets()[0].querySelector('.note-relation')).toHaveTextContent('USES');
    expect(within(bullets()[0]).getByRole('button', { name: 'Heap' })).toBeInTheDocument();
    fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
    type('Plain text');
    await flush();
    expect(save).toHaveBeenCalledWith([block('a', 'uses:: [[c:9]] — for the frontier'), block('b', 'Plain text')], undefined);
    expect(api.updateNote).not.toHaveBeenCalled();
  });

  it('renders LaTeX in bullets and shows the source while editing', () => {
    setup([block('a', 'Euler: $e^{i\\pi}+1=0$'), block('b', '$$\\frac{a}{b}$$')]);
    expect(bullets()[0].querySelector('.note-math .katex')).not.toBeNull();
    expect(bullets()[1].querySelector('.note-math-display .katex-display')).not.toBeNull();
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    expect(input()).toHaveValue('Euler: $e^{i\\pi}+1=0$');
  });

  it('renames the note from its title', async () => {
    const { props } = setup([block('a', 'Body')]);
    const title = screen.getByRole('textbox', { name: 'Note title' });
    fireEvent.change(title, { target: { value: '  Dijkstra  ' } });
    fireEvent.keyDown(title, { key: 'Enter' });
    expect(props.onRename).toHaveBeenCalledWith('Dijkstra');
    expect(input()).toHaveValue('Body');
  });
  describe('special bullets', () => {
    const journal = (blocks: NoteBlock[], onPromote = vi.fn(async () => undefined)) =>
      setup(blocks, { onPromote, suggest: vi.fn(async () => ({ folder_id: null, folder_name: 'Inbox', inbox: true })) });
    const text = (index: number) => bullets()[index].querySelector('.note-text')!;

    it('">> " marks a bullet to send, and it asks what it is once you move on from its branch', async () => {
      const onPromote = vi.fn(async () => undefined);
      journal([block('a', ''), block('b', 'Next thought')], onPromote);
      fireEvent.mouseDown(text(0));
      type('>> Bellman-Ford');
      expect(input().value).toBe('Bellman-Ford');
      expect(screen.getByRole('button', { name: 'Send to your files' })).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'Send to your files' })).not.toBeInTheDocument();

      fireEvent.keyDown(input(), { key: 'Enter' });
      type('Relaxes every edge V-1 times');
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // still inside its branch

      fireEvent.mouseDown(text(2));
      const dialog = screen.getByRole('dialog', { name: 'Send to your files' });
      expect(within(dialog).getByRole('radio', { name: 'Concept page' })).toBeChecked();
      expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('Bellman-Ford');

      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send' })); });
      expect(savedBlocks()?.[0]).toMatchObject({ id: 'a', text: 'Bellman-Ford', kind: 'send' });
      expect(onPromote).toHaveBeenCalledWith('a', { kind: 'concept', name: 'Bellman-Ford', folder_id: null });
    });

    it('Later keeps the bullet waiting without asking again, and its arrow reopens the question', async () => {
      journal([block('a', 'Bellman-Ford'), block('b', 'Next')]);
      fireEvent.click(screen.getAllByRole('button', { name: 'Mark as a special bullet' })[0]);
      fireEvent.mouseDown(text(0));
      fireEvent.mouseDown(text(1));
      fireEvent.click(screen.getByRole('button', { name: 'Later' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      fireEvent.mouseDown(text(0));
      fireEvent.mouseDown(text(1));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await flush();
      expect(savedBlocks()?.[0].kind).toBe('send');

      fireEvent.click(screen.getByRole('button', { name: 'Send to your files' }));
      fireEvent.click(screen.getByRole('button', { name: 'Unmark' }));
      await flush();
      expect(savedBlocks()?.[0].kind).toBeUndefined();
    });

    it('has no special bullets outside the journal', () => {
      setup([block('a', '')]);
      expect(screen.queryByRole('button', { name: 'Mark as a special bullet' })).not.toBeInTheDocument();
      fireEvent.mouseDown(text(0));
      type('>> quoted');
      expect(input().value).toBe('>> quoted');
    });
  });
});
