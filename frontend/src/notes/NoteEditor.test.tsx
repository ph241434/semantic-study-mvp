import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Concept, NoteBlock, NoteDetail } from '../types';

vi.mock('../api/client', () => ({ api: { updateNote: vi.fn() } }));

import { api } from '../api/client';
import { recordHistory } from '../workspace/history';
import { lineFormat } from './lineFormat';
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
  it('saves outlines in order when an earlier request is slow, even after leaving the editor', async () => {
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    vi.mocked(api.updateNote).mockImplementationOnce(() => new Promise((resolve) => { finishFirst = () => resolve(note()); }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishSecond = () => resolve(note()); }));
    const { unmount } = setup([block('a', 'Original')]);
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('First change'); await flush();
    type('Newest change'); await flush();
    expect(api.updateNote).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => { finishFirst(); });
    expect(api.updateNote).toHaveBeenCalledTimes(2);
    expect(savedBlocks()?.[0].text).toBe('Newest change');
    await act(async () => { finishSecond(); });
  });

  it('does not promote a branch when flushing its note fails, and can retry the save later', async () => {
    vi.mocked(api.updateNote).mockRejectedValue(new Error('Backend disconnected'));
    const onPromote = vi.fn();
    const { props } = setup([
      { ...block('a', 'Queue concept{}'), kind: 'send', style: 'text' },
      { ...block('b', 'Stores the next work', 1), style: 'text' },
      { ...block('c', 'Another line'), style: 'text' },
    ], { freeText: true, onPromote });
    fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
    type('A changed explanation');
    await act(async () => { fireEvent.mouseDown(bullets()[2].querySelector('.note-text')!); });
    expect(onPromote).not.toHaveBeenCalled();
    expect(props.onError).toHaveBeenCalledWith('Backend disconnected');
    vi.mocked(api.updateNote).mockResolvedValue(note());
    type('A later edit');
    await flush();
    expect(savedBlocks()?.[1].text).toBe('A changed explanation');
    expect(savedBlocks()?.[2].text).toBe('A later edit');
    expect(props.onError).toHaveBeenLastCalledWith(null);
  });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(api.updateNote).mockImplementation(async () => note());
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

  it('starts an empty note with one bullet, then Enter and Tab build a nested outline that saves itself', async () => {
    setup();
    expect(screen.getByTestId('note-editor')).not.toHaveTextContent(/Start|Tab indents/); // no instructions on the page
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

  it('completes [[ with the rest of the name faded after the caret, and Tab accepts it as a link by id', async () => {
    const { props, container } = setup([block('a', '')]);
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Pop the [[pri');
    expect(container.querySelector('.note-ghost-text')).toHaveTextContent('ority queue]]');
    expect(screen.getByRole('button', { name: 'Accept suggestion: Priority queue' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    fireEvent.keyDown(input(), { key: 'Tab' });
    expect(input()).toHaveValue('Pop the [[Priority queue]]');
    expect(container.querySelector('.note-ghost')).not.toBeInTheDocument();

    fireEvent.blur(input());
    await flush();
    expect(savedBlocks()?.[0].text).toBe('Pop the [[c:7]]');
    fireEvent.click(screen.getByRole('button', { name: 'Priority queue' }));
    expect(props.onOpenConcept).toHaveBeenCalledWith(7);
  });

  it('names a match found inside a name beside the line, and the arrow keys cycle through the matches', () => {
    const { container } = setup([block('a', '')]);
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('[[e');
    expect(container.querySelector('.note-ghost-text')).not.toBeInTheDocument(); // neither name starts with "e"
    expect(screen.getByRole('button', { name: 'Accept suggestion: Priority queue' })).toHaveTextContent('→ Priority queue1 of 2 · ↑↓Tab');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(screen.getByRole('status')).toHaveTextContent('Suggestion: Heap, 2 of 2');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input()).toHaveValue('[[Heap]]');
  });

  it('waits for a name before suggesting anything, and Esc dismisses the suggestion', () => {
    const { container } = setup([block('a', '')]);
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('See [[');
    expect(screen.queryByRole('button', { name: /Accept suggestion/ })).not.toBeInTheDocument();
    type('See [[He');
    expect(container.querySelector('.note-ghost-text')).toHaveTextContent('ap]]');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByRole('button', { name: /Accept suggestion/ })).not.toBeInTheDocument();
    expect(input()).toHaveValue('See [[He');
  });

  it('shows asterisks as typed: there is no bold or italic', () => {
    setup([block('a', 'A **greedy** *idea*')]);
    expect(bullets()[0]).toHaveTextContent('A **greedy** *idea*');
    expect(bullets()[0].querySelector('strong, em')).toBeNull();
  });

  it('Backspace at the start of an indented bullet unindents it instead of joining it to the bullet above', () => {
    setup([block('a', 'Parent'), block('b', 'Child', 1), block('c', 'Grandchild', 2)]);
    fireEvent.mouseDown(bullets()[2].querySelector('.note-text')!);
    input().setSelectionRange(0, 0);
    fireEvent.keyDown(input(), { key: 'Backspace' });
    expect(bullets().map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2', '2']);
    input().setSelectionRange(0, 0);
    fireEvent.keyDown(input(), { key: 'Backspace' });
    expect(bullets().map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2', '1']);
    expect(input()).toHaveValue('Grandchild'); // still its own bullet, cursor still in it
    input().setSelectionRange(0, 0);
    fireEvent.keyDown(input(), { key: 'Backspace' }); // at the left edge, it joins the line above as before
    expect(bullets()).toHaveLength(2);
    expect(input()).toHaveValue('ChildGrandchild');
  });

  it('Enter on an empty indented bullet steps it out a level', () => {
    setup([block('a', 'Parent'), block('b', 'Child', 1)]);
    fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(bullets().map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2', '2']);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(bullets().map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2', '1']);
    expect(bullets()).toHaveLength(3);
  });

  it('has no collapsing: every bullet shows, even one saved as folded', () => {
    setup([block('a', 'Parent', 0, true), block('b', 'Child', 1), block('c', 'Next')]);
    expect(bullets().map((item) => item.textContent)).toEqual(['Parent', 'Child', 'Next']);
    expect(screen.queryByRole('button', { name: /Collapse|Expand/ })).not.toBeInTheDocument();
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

  it('highlights the bullet it was opened at, without saving anything', async () => {
    const { unmount } = setup([block('a', 'Parent', 0, true), block('b', 'Child', 1), block('c', 'Next')], { highlight: { blockId: 'b', requestId: 1 } });
    expect(screen.getByText('Child').closest('[data-testid="note-block"]')).toHaveClass('note-block-flash');
    await flush();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText('Child').closest('[data-testid="note-block"]')).not.toHaveClass('note-block-flash');
    fireEvent.blur(screen.getByTestId('note-editor'), { relatedTarget: document.body });
    await flush();
    unmount();
    expect(api.updateNote).not.toHaveBeenCalled();
  });

  it('a new name asks what it is and what it connects to in faded bullets, which stay in the note and make the concept', async () => {
    const createConcept = vi.fn(async (details: { name: string }) => ({ id: 30, name: details.name }) as Concept);
    const { container } = setup([block('a', '')], { createConcept });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Compare with [[Bellman-Ford');
    expect(container.querySelector('.note-ghost-text')).toHaveTextContent(']]');
    expect(screen.getByRole('button', { name: 'Accept suggestion: New concept "Bellman-Ford"' })).toHaveTextContent('new concept');
    fireEvent.keyDown(input(), { key: 'Tab' });

    const draft = screen.getByRole('group', { name: 'New concept: Bellman-Ford' });
    const what = within(draft).getByRole('textbox', { name: 'What it is' });
    const connects = within(draft).getByRole('textbox', { name: 'What it connects to' });
    expect(what).toHaveFocus();
    expect(connects).toHaveAttribute('placeholder', '/uses [[…]]');
    fireEvent.change(what, { target: { value: 'An algorithm for negative edge weights' } });
    fireEvent.keyDown(what, { key: 'Tab' });
    expect(connects).toHaveFocus();
    expect(connects).toHaveValue('/uses [[');

    fireEvent.change(connects, { target: { value: '/uses [[He' } });
    expect(draft.querySelector('.note-ghost-text')).toHaveTextContent('ap]]');
    fireEvent.keyDown(connects, { key: 'Tab' });
    expect(connects).toHaveValue('/uses [[Heap]]');
    expect(createConcept).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(connects, { key: 'Tab' }); });

    expect(createConcept).toHaveBeenCalledWith({
      name: 'Bellman-Ford',
      concept_type: 'algorithm',
      description: 'An algorithm for negative edge weights',
      relation: { type: 'uses', target_id: 9 },
      near: [],
    });
    expect(screen.queryByRole('group', { name: /New concept/ })).not.toBeInTheDocument();
    await flush();
    expect(savedBlocks()?.map(({ text, depth }) => [text, depth])).toEqual([
      ['Compare with [[c:30]]', 0],
      ['An algorithm for negative edge weights', 1],
      ['uses:: [[c:9]]', 1],
    ]);
  });

  it('leaves out detail bullets left blank, and Esc creates the concept with just its name', async () => {
    const createConcept = vi.fn(async (details: { name: string }) => ({ id: 31, name: details.name }) as Concept);
    setup([block('a', 'Before'), block('b', '')], { createConcept });
    fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
    type('[[Floyd-Warshall');
    fireEvent.keyDown(input(), { key: 'Enter' });
    const what = screen.getByRole('textbox', { name: 'What it is' });
    fireEvent.keyDown(what, { key: 'Tab' }); // visits "what it connects to" but writes nothing there
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'What it connects to' }), { key: 'Escape' }); });
    expect(createConcept).toHaveBeenCalledWith({ name: 'Floyd-Warshall', concept_type: 'concept', description: '', relation: null, near: [] });
    await flush();
    expect(savedBlocks()?.map((item) => item.text)).toEqual(['Before', '[[c:31]]']);
  });

  it('offers close spellings first; Backspace in the empty first bullet keeps the name as plain text', async () => {
    const createConcept = vi.fn();
    setup([block('a', '')], { createConcept });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Pop the [[priority queues');
    expect(screen.getByRole('button', { name: 'Accept suggestion: Priority queue' })).toHaveTextContent('→ Priority queue');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    fireEvent.keyDown(input(), { key: 'Enter' });

    const draft = screen.getByRole('group', { name: 'New concept: priority queues' });
    expect(within(draft).getByRole('button', { name: 'Priority queue' })).toBeInTheDocument(); // "Did you mean"
    fireEvent.keyDown(within(draft).getByRole('textbox', { name: 'What it is' }), { key: 'Backspace' });
    expect(createConcept).not.toHaveBeenCalled();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(input()).toHaveValue('Pop the [[priority queues]]');

    // The unlinked name stays clickable: its faded bullets offer the close match, which links the existing concept.
    fireEvent.blur(input());
    fireEvent.click(screen.getByRole('button', { name: 'priority queues' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'New concept: priority queues' })).getByRole('button', { name: 'Priority queue' }));
    await flush();
    expect(savedBlocks()?.[0].text).toBe('Pop the [[c:7]]');
    expect(createConcept).not.toHaveBeenCalled();
  });

  it('shows relation bullets with their type and saves through the given save function', async () => {
    const save = vi.fn(async () => undefined);
    setup([block('a', 'uses:: [[c:9]] — for the frontier'), block('b', 'Plain')], { save });
    expect(bullets()[0].querySelector('.note-relation')).toHaveTextContent(/^uses$/);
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
  describe('sending from the journal: /new and /add', () => {
    const entries = [
      { id: 1, parent_id: null, name: 'Algorithms', entry_type: 'folder' as const, concept_id: null, sort_order: 0 },
      { id: 2, parent_id: 1, name: 'Graph Algorithms', entry_type: 'folder' as const, concept_id: null, sort_order: 0 },
      { id: 3, parent_id: 2, name: 'Heap', entry_type: 'concept' as const, concept_id: 9, sort_order: 0 },
    ];
    const line = (id: string, text: string, kind?: 'send' | 'add', depth = 0): NoteBlock => ({ ...block(id, text, depth), ...(kind ? { kind } : {}) });
    const journal = (blocks: NoteBlock[], onPromote: (...args: unknown[]) => Promise<unknown> = vi.fn(async () => undefined)) =>
      setup(blocks, { freeText: true, entries, onPromote: onPromote as never });
    const text = (index: number) => bullets()[index].querySelector('.note-text')!;
    const hint = () => screen.getByRole('button', { name: /^Accept: / });
    const moveOn = async (index: number) => { await act(async () => { fireEvent.mouseDown(text(index)); }); await flush(); };

    it('/ opens the command menu: Tab makes a ◇ line, ↓ then Enter a + line, and typing it in full works too', () => {
      journal([line('a', ''), line('b', ''), line('c', '')]);
      fireEvent.mouseDown(text(0));
      type('/');
      const menu = screen.getByRole('listbox', { name: 'Commands' });
      expect(within(menu).getAllByRole('option').map((option) => option.textContent)).toEqual(expect.arrayContaining(['/newa new concept page', '/addadd to a concept', '/linklink a concept by name', '/usesuses another concept', '/algorithmthis is an algorithm']));
      expect(within(menu).getByRole('option', { selected: true })).toHaveTextContent('/new');
      expect(menu).toHaveTextContent('Send to Files'); // grouped
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(within(bullets()[0]).getByRole('img', { name: 'New concept line' })).toHaveTextContent('◇');
      expect(input()).toHaveValue('');

      fireEvent.keyDown(input(), { key: 'Escape' });
      fireEvent.mouseDown(text(1));
      type('/');
      fireEvent.keyDown(input(), { key: 'ArrowDown' });
      expect(within(screen.getByRole('listbox', { name: 'Commands' })).getByRole('option', { selected: true })).toHaveTextContent('/add');
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(within(bullets()[1]).getByRole('img', { name: 'Add-to-concept line' })).toHaveTextContent('+');

      fireEvent.mouseDown(text(2));
      type('/add Heap');
      expect(within(bullets()[2]).getByRole('img', { name: 'Add-to-concept line' })).toBeInTheDocument();
      expect(input()).toHaveValue('Heap');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // no popups anywhere
    });

    it('a ◇ name gets a faded concept{folder}: Tab opens the braces, Tab takes the guessed folder, moving on sends it', async () => {
      const onPromote = vi.fn(async () => ({ id: 3, name: 'Day', folder_id: null, sort_order: 0, created_at: '', updated_at: '', blocks: [block('a', '→ [[c:7]]'), block('n', 'Next')] }));
      const { container } = journal([line('a', '', 'send'), line('u', 'uses:: [[c:9]]', undefined, 1), line('n', 'Next')], onPromote);
      fireEvent.mouseDown(text(0));
      type('Hello');
      expect(container.querySelector('.note-ghost-text')).toHaveTextContent('concept{Graph Algorithms}'); // where Heap lives
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('Hello concept{');
      expect(container.querySelector('.note-ghost-text')).toHaveTextContent('Graph Algorithms}');
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('Hello concept{Graph Algorithms}');

      await moveOn(2);
      expect(onPromote).toHaveBeenCalledWith('a', { kind: 'concept', name: 'Hello', folder_name: 'Graph Algorithms', auto: false });
      expect(bullets().map((item) => item.textContent)).toEqual(['→ Priority queue', 'Next']); // the branch left; its link stayed
    });

    it('completes a folder typed in the braces, and empty braces file it automatically', async () => {
      const onPromote = vi.fn(async () => undefined);
      const { container } = journal([line('a', 'Hi concept{', 'send'), line('b', 'Bye concept{}', 'send'), line('n', 'Next')], onPromote);
      fireEvent.mouseDown(text(0));
      type('Hi concept{gra');
      expect(container.querySelector('.note-ghost-text')).toHaveTextContent('ph Algorithms}');
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('Hi concept{Graph Algorithms}');
      await moveOn(1);
      expect(onPromote).toHaveBeenCalledWith('a', expect.objectContaining({ folder_name: 'Graph Algorithms' }));
      await moveOn(2);
      expect(onPromote).toHaveBeenCalledWith('b', { kind: 'concept', name: 'Bye', folder_id: null, auto: true });
    });

    it('a ◇ name that is already a concept offers Tab to add to it instead', () => {
      journal([line('a', '', 'send')]);
      fireEvent.mouseDown(text(0));
      type('heap');
      expect(hint()).toHaveAccessibleName('Accept: “Heap” is already a concept · Tab adds to it');
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(within(bullets()[0]).getByRole('img', { name: 'Add-to-concept line' })).toBeInTheDocument();
      expect(input()).toHaveValue('Heap');
    });

    it('a + line completes a concept name and sends the lines under it', async () => {
      const onPromote = vi.fn(async () => undefined);
      const { container } = journal([line('a', '', 'add'), line('c', 'Sift down is O(log n)', undefined, 1), line('n', 'Next')], onPromote);
      fireEvent.mouseDown(text(0));
      type('Pri');
      expect(container.querySelector('.note-ghost-text')).toHaveTextContent('ority queue');
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('Priority queue');
      await moveOn(2);
      expect(onPromote).toHaveBeenCalledWith('a', { kind: 'concept_addition', concept_id: 7 });
    });

    it('says faintly why a line was not sent, and tries again next time', async () => {
      const taken = Object.assign(new Error('exists'), { status: 409 });
      const onPromote = vi.fn().mockRejectedValueOnce(taken).mockResolvedValue(undefined);
      journal([line('e', 'Heap', 'add'), line('u', 'Hepa', 'add'), line('k', 'x', undefined, 1), line('w', 'Hello', 'send'), line('n', 'Next')], onPromote);
      fireEvent.mouseDown(text(0));
      await moveOn(1);
      expect(screen.getByText('Add lines under it to send them')).toBeInTheDocument();
      await moveOn(3);
      expect(screen.getByText('No concept called “Hepa” · /new makes one')).toBeInTheDocument();
      await moveOn(4);
      expect(screen.getByText('“Hello” already exists · /add adds to it')).toBeInTheDocument();
      await moveOn(3);
      await moveOn(4);
      expect(onPromote).toHaveBeenCalledTimes(2); // tried again on leaving it again
      expect(screen.queryByText('“Hello” already exists · /add adds to it')).not.toBeInTheDocument();
    });

    it('stepping out of the branch with Enter on an empty line sends it, as moving to another line does', async () => {
      const onPromote = vi.fn(async () => undefined);
      journal([line('a', 'Tree concept{}', 'send'), line('c', 'A summary', undefined, 1)], onPromote);
      fireEvent.mouseDown(text(1));
      input().setSelectionRange(9, 9);
      fireEvent.keyDown(input(), { key: 'Enter' }); // an empty line under it
      expect(onPromote).not.toHaveBeenCalled();
      await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }); }); // empty again: steps out of the branch
      await flush();
      expect(onPromote).toHaveBeenCalledWith('a', { kind: 'concept', name: 'Tree', folder_id: null, auto: true });
    });

    it('has no commands outside the journal', () => {
      setup([block('a', '')], { onPromote: vi.fn() as never });
      fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
      type('/new thing');
      expect(input()).toHaveValue('/new thing');
      expect(screen.queryByRole('img', { name: /concept line/ })).not.toBeInTheDocument();
    });
  });

  describe('slash commands for a relationship or a kind', () => {
    it('/us completes to /uses [[ and links a concept; /alg sets the kind, shown as a plain line', async () => {
      const save = vi.fn(async (_blocks: NoteBlock[]) => undefined);
      setup([{ ...block('a', ''), style: 'text' }, { ...block('b', ''), style: 'text' }], { freeText: true, save });
      fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
      type('/');
      expect(screen.getByRole('listbox', { name: 'Commands' })).not.toHaveTextContent('/new'); // only the journal sends
      type('/us');
      const options = within(screen.getByRole('listbox', { name: 'Commands' })).getAllByRole('option');
      expect(options.map((option) => option.textContent)).toEqual(['/usesuses another concept']);
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('/uses [[');
      type('/uses [[Heap]]');
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect(bullets()[0].querySelector('.note-relation')).toHaveTextContent(/^uses$/);

      fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
      type('/alg');
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('/algorithm');
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect(bullets()[1].querySelector('.note-text')).toHaveTextContent('kindalgorithm');
      await flush();
      expect(save.mock.calls.at(-1)?.[0].map((item) => item.text)).toEqual(['uses:: [[c:9]]', 'type:: algorithm']);
    });
  });

  describe('clicking the empty page', () => {
    it('below the last line puts the cursor at its end; over a bullet, in that line; on the title or text, nothing extra', () => {
      setup([block('a', 'First'), block('b', 'Last line')]);
      fireEvent.mouseDown(screen.getByTestId('note-editor'), { button: 0, clientX: 300, clientY: 500 });
      expect(input()).toHaveValue('Last line');
      expect(input()).toHaveFocus();
      expect(input().selectionStart).toBe('Last line'.length);

      fireEvent.keyDown(input(), { key: 'Escape' });
      fireEvent.mouseDown(bullets()[0].querySelector('.note-bullet')!, { button: 0, clientX: 300, clientY: 0 });
      expect(input()).toHaveValue('First');

      fireEvent.keyDown(input(), { key: 'Escape' });
      fireEvent.mouseDown(screen.getByRole('textbox', { name: 'Note title' }), { button: 0, clientY: 0 });
      expect(screen.queryByRole('textbox', { name: 'Bullet text' })).not.toBeInTheDocument(); // the title keeps the click
      fireEvent.mouseDown(screen.getByTestId('note-editor'), { button: 2, clientY: 500 });
      expect(screen.queryByRole('textbox', { name: 'Bullet text' })).not.toBeInTheDocument(); // a right-click doesn't edit
    });

    it('leaves what is shown under the outline alone', () => {
      setup([block('a', 'Only line')], { children: <section data-testid="under">Mentioned in</section> });
      fireEvent.mouseDown(screen.getByTestId('under'), { button: 0, clientY: 500 });
      expect(screen.queryByRole('textbox', { name: 'Bullet text' })).not.toBeInTheDocument();
    });
  });

  describe('not losing what you write', () => {
    const elsewhere = () => Object.assign(new Error('Changed'), { status: 409, detail: { code: 'changed_elsewhere' } });
    const startTyping = (value: string) => { fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!); type(value); };
    const closing = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };

    it('saves at once when the tab closes or is hidden, asking first only when that save may not make it', async () => {
      setup([block('a', 'Before')]);
      startTyping('Last words');
      expect(closing()).toBe(false);
      expect(savedBlocks()).toEqual([block('a', 'Last words')]);
      await flush();
      expect(api.updateNote).toHaveBeenCalledTimes(1); // the usual pause has nothing left to save

      type('Then this');
      window.dispatchEvent(new Event('pagehide'));
      expect(savedBlocks()).toEqual([block('a', 'Then this')]);
      type('And this'); // while that save is still on its way
      expect(closing()).toBe(true);
      await flush();
      expect(savedBlocks()).toEqual([block('a', 'And this')]);

      vi.mocked(api.updateNote).mockRejectedValue(new Error('Cannot reach the local API'));
      type('Offline');
      await flush();
      expect(closing()).toBe(true); // it couldn't be saved
    });

    it('sends the version it was edited from, and lets you choose when the note changed somewhere else', async () => {
      const onReload = vi.fn();
      const onError = vi.fn();
      vi.mocked(api.updateNote).mockResolvedValueOnce({ ...note(), version: 'v2' });
      const { unmount } = setup([], { note: { ...note([block('a', 'Before')]), version: 'v1' } as never, onReload, onError });
      startTyping('First');
      await flush();
      type('Second');
      vi.mocked(api.updateNote).mockRejectedValueOnce(elsewhere());
      await flush();
      expect(vi.mocked(api.updateNote).mock.calls.map((call) => call[1].base)).toEqual(['v1', 'v2']);
      expect(screen.getByRole('alert')).toHaveTextContent('changed somewhere else');
      expect(onError).not.toHaveBeenCalledWith(expect.any(String));
      expect(input()).toHaveValue('Second'); // nothing you wrote is gone

      type('Second, and more');
      await flush();
      expect(api.updateNote).toHaveBeenCalledTimes(2); // it waits for your choice
      fireEvent.click(screen.getByRole('button', { name: 'Show the other one' }));
      expect(onReload).toHaveBeenCalledTimes(1);

      vi.mocked(api.updateNote).mockResolvedValueOnce({ ...note(), version: 'v4' });
      fireEvent.click(screen.getByRole('button', { name: 'Keep this one' }));
      await flush();
      expect(vi.mocked(api.updateNote).mock.calls.at(-1)?.[1]).toEqual({ blocks: [block('a', 'Second, and more')] }); // replaces it
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      unmount();
    });
  });

  describe('the / menu', () => {
    const menu = () => screen.queryByRole('listbox', { name: 'Commands' });

    it('offers /flowchart on a page, and inside a flowchart the kinds of step, in the coding font', () => {
      setup([{ ...block('f', 'flowchart:: Steps'), style: 'text' }, { ...block('a', '', 1), style: 'text' }, { ...block('z', ''), style: 'text' }], { freeText: true, renderFlowchart: (_lineId, editLine) => <button type="button" data-testid="drawing" onClick={() => editLine('a')} /> });
      expect(bullets()).toHaveLength(2); // the step line is drawn, not listed
      fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
      type('/fl');
      expect(within(menu()!).getAllByRole('option').map((option) => option.textContent)).toEqual(['/flowcharta flowchart from the steps under it']);
      expect(input()).toHaveClass('note-input-command');
      fireEvent.keyDown(input(), { key: 'Escape' });
      fireEvent.keyDown(input(), { key: 'Escape' });

      fireEvent.click(screen.getByTestId('drawing')); // opens the step line: the flowchart's lines are shown
      expect(input()).toHaveValue('');
      type('/');
      const options = within(menu()!).getAllByRole('option').map((option) => option.querySelector('.slash-menu-command')?.textContent);
      expect(options).toEqual(expect.arrayContaining(['/start', '/decision', '/io', '/stop', '/link']));
      expect(menu()).not.toHaveTextContent('/uses'); // no relationships inside a flowchart
      type('/de');
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('/decision ');
    });

    it('shows a command or [[ link being written in another colour until it is done', () => {
      setup([{ ...block('a', ''), style: 'text' }], { freeText: true });
      fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
      const pending = () => document.querySelector('.note-pending')?.textContent ?? null;
      type('/us');
      expect(pending()).toBe('/us');
      expect(input()).toHaveClass('note-input-overlaid', 'note-input-command'); // at the start of a line: the coding font too
      expect(document.querySelector('.note-pending-line')).toHaveClass('note-ghost-command');
      fireEvent.keyDown(input(), { key: 'Tab' }); // /uses [[
      expect(pending()).toBe('[[');
      type('/uses [[He');
      expect(pending()).toBe('[[He');
      expect(input()).not.toHaveClass('note-input-command'); // mid-line: colour only, so the caret stays where the text is
      type('/uses [[Heap]] for the frontier');
      expect(pending()).toBeNull(); // done: back to ordinary text
      expect(input()).not.toHaveClass('note-input-overlaid');
      type('Runs on a /li');
      expect(pending()).toBe('/li');
    });

    it('colours a flowchart like code, shows -> as →, marks a back to that finds nothing, and indents after a question', () => {
      setup([{ ...block('f', 'flowchart:: Search'), style: 'text' }, { ...block('a', 'Look at the middle', 1), style: 'text' }, { ...block('q', 'Is it the target?', 1), style: 'text' },
        { ...block('y', 'yes -> Found it', 2), style: 'text' }, { ...block('n', 'no -> Step left -> back to nowhere', 2), style: 'text' }],
      { freeText: true, renderFlowchart: (_lineId, editLine) => <button type="button" data-testid="drawing" onClick={() => editLine('q')} /> });
      fireEvent.click(screen.getByTestId('drawing'));
      const yes = bullets()[3];
      expect(yes.querySelector('.flow-token-label.flow-token-yes')).toHaveTextContent('yes');
      expect(yes.querySelector('.flow-token-arrow')).toHaveTextContent('→');
      expect(bullets()[4].querySelector('.flow-token-missing')).toHaveTextContent('nowhere'); // lint: no such step
      expect(yes).toHaveClass('note-block-flow');
      // Enter at the end of the question: the new line goes one level in, for its branches.
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(bullets()[3]).toHaveAttribute('aria-level', '3');
    });

    it('draws a flowchart in place of its step lines while none of them is edited', () => {
      setup([{ ...block('f', 'flowchart:: Steps'), style: 'text' }, { ...block('a', 'First', 1), style: 'text' }, { ...block('b', 'Second', 1), style: 'text' }],
        { freeText: true, renderFlowchart: (lineId, editLine) => <button type="button" data-testid="drawing" onClick={() => editLine('b')}>{lineId}</button> });
      expect(bullets().map((row) => row.textContent)).toEqual(['flowchartSteps']);
      fireEvent.click(screen.getByTestId('drawing'));
      expect(bullets()).toHaveLength(3);
      expect(input()).toHaveValue('Second');
      expect(bullets()[2].nextElementSibling).toBe(screen.getByTestId('drawing')); // below the lines while editing
    });

    it('/link puts [[ where you are, also after a space in a line, and opens the concept completion', () => {
      setup([{ ...block('a', ''), style: 'text' }], { freeText: true });
      fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
      type('Runs on a /li');
      expect(within(menu()!).getAllByRole('option').map((option) => option.textContent)).toEqual(['/linklink a concept by name']); // only inline commands mid-line
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(input()).toHaveValue('Runs on a [[');
      type('Runs on a [[He');
      expect(screen.getByRole('button', { name: 'Accept suggestion: Heap' })).toBeInTheDocument();
    });

    it('closes with Esc, is clickable, and stays out of the way of slashes in ordinary text', () => {
      setup([{ ...block('a', ''), style: 'text' }, { ...block('b', ''), style: 'text' }], { freeText: true });
      fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
      type('and/or');
      expect(menu()).toBeNull(); // a slash inside a word
      type('/');
      expect(menu()).not.toBeNull();
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect(menu()).toBeNull();
      expect(input()).toHaveValue('/'); // still editing: Esc only closed the menu
      fireEvent.keyDown(input(), { key: 'Escape' });

      fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
      type('/def');
      fireEvent.mouseDown(within(menu()!).getByRole('option', { name: /\/definition/ }));
      expect(input()).toHaveValue('/definition');
      expect(menu()).toBeNull(); // a whole kind: nothing left to choose
    });
  });

  describe('journal notes: free text', () => {
    const row = (index: number) => bullets()[index];
    const text = (index: number) => row(index).querySelector('.note-text')!;

    it('writes plain text lines; "- " makes a bullet, and Enter on empty bullets walks back out to plain text', async () => {
      setup([], { freeText: true });
      expect(row(0)).toHaveClass('note-block-text');
      expect(row(0).querySelector('.note-bullet')).toBeNull();
      fireEvent.mouseDown(text(0));
      type('Went over shortest paths');
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(row(1)).toHaveClass('note-block-text'); // a new line keeps the line's look

      type('- Dijkstra');
      expect(input()).toHaveValue('Dijkstra');
      expect(row(1)).not.toHaveClass('note-block-text');
      expect(row(1).querySelector('.note-bullet')).not.toBeNull();
      fireEvent.keyDown(input(), { key: 'Enter' });
      fireEvent.keyDown(input(), { key: 'Tab' });
      type('needs positive weights');
      fireEvent.keyDown(input(), { key: 'Enter' }); // an empty bullet under it
      fireEvent.keyDown(input(), { key: 'Enter' }); // steps out to the left edge
      expect(row(3).getAttribute('aria-level')).toBe('1');
      expect(row(3)).not.toHaveClass('note-block-text');
      fireEvent.keyDown(input(), { key: 'Enter' }); // and out of the list, to plain text
      expect(row(3)).toHaveClass('note-block-text');
      type('# Back to writing');
      expect(row(3)).not.toHaveClass('note-block-heading'); // no headings: it stays text as typed

      await flush();
      expect(savedBlocks()?.map(({ text: value, style, depth }) => [value, style, depth])).toEqual([
        ['Went over shortest paths', 'text', 0], ['Dijkstra', undefined, 0], ['needs positive weights', undefined, 1], ['# Back to writing', 'text', 0],
      ]);
    });

    it('Backspace at the start unindents first, then turns a bullet into text, then joins the line above', () => {
      setup([{ ...block('a', 'Notes'), style: 'text' }, block('b', 'Parent'), block('c', 'Child', 1)], { freeText: true });
      fireEvent.mouseDown(text(2));
      input().setSelectionRange(0, 0);
      fireEvent.keyDown(input(), { key: 'Backspace' });
      expect(row(2).getAttribute('aria-level')).toBe('1');
      expect(row(2)).not.toHaveClass('note-block-text');
      fireEvent.keyDown(input(), { key: 'Backspace' });
      expect(row(2)).toHaveClass('note-block-text');
      fireEvent.keyDown(input(), { key: 'Backspace' });
      expect(bullets()).toHaveLength(2);
      expect(input()).toHaveValue('ParentChild');
    });

    it('Backspace at the start of a ◇ or + line takes the marker off and leaves plain text', () => {
      setup([{ ...block('a', 'Johnson'), kind: 'send' }], { freeText: true, onPromote: vi.fn() as never });
      fireEvent.mouseDown(text(0));
      expect(within(row(0)).getByRole('img', { name: 'New concept line' })).toBeInTheDocument();
      input().setSelectionRange(0, 0);
      fireEvent.keyDown(input(), { key: 'Backspace' });
      expect(within(row(0)).queryByRole('img', { name: 'New concept line' })).not.toBeInTheDocument();
      expect(input()).toHaveValue('Johnson');
    });
    it('leaves notes in the files as bullet outlines', () => {
      setup([]);
      expect(row(0)).not.toHaveClass('note-block-text');
      fireEvent.mouseDown(text(0));
      type('# not a heading');
      expect(input()).toHaveValue('# not a heading');
    });
  });
  it('aligns the line being written from outside (the top bar), and the next line keeps it', async () => {
    setup([block('a', 'Title line'), block('b', 'Body')]);
    expect(lineFormat.get()).toBeNull(); // nothing being written: the buttons have nothing to act on
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    expect(lineFormat.get()?.align).toBe('left');
    act(() => { lineFormat.get()!.apply('center'); });
    expect(input()).toHaveStyle({ textAlign: 'center' });
    expect(lineFormat.get()?.align).toBe('center');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input()).toHaveStyle({ textAlign: 'center' });
    act(() => { lineFormat.get()!.apply('right'); });
    await flush();
    expect(savedBlocks()?.map((item) => item.align)).toEqual(['center', 'right', undefined]);
    act(() => { lineFormat.get()!.apply('left'); });
    await flush();
    expect(savedBlocks()?.[1].align).toBeUndefined(); // left is the plain default
  });
});
