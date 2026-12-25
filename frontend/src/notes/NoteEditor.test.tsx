import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Concept, NoteBlock, NoteDetail } from '../types';

vi.mock('../api/client', () => ({ api: { updateNote: vi.fn() } }));

import { api } from '../api/client';
import { startingAttributes } from '../workspace/attributeSetting';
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
      { ...block('s', 'A line of work', 1), style: 'text' },
      { ...block('b', 'Stores the next work', 1), style: 'text' },
      { ...block('c', 'Another line'), style: 'text' },
    ], { freeText: true, onPromote });
    fireEvent.mouseDown(bullets()[2].querySelector('.note-text')!);
    type('A changed explanation');
    await act(async () => { fireEvent.mouseDown(bullets()[3].querySelector('.note-text')!); });
    expect(onPromote).not.toHaveBeenCalled();
    expect(props.onError).toHaveBeenCalledWith('Backend disconnected');
    vi.mocked(api.updateNote).mockResolvedValue(note());
    type('A later edit');
    await flush();
    expect(savedBlocks()?.[2].text).toBe('A changed explanation');
    expect(savedBlocks()?.[3].text).toBe('A later edit');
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

  const part = (name: string) => screen.getByRole(name === '+' || name === 'folder' ? 'combobox' : 'textbox', { name }) as HTMLTextAreaElement;
  const labels = (form: HTMLElement) => [...form.querySelectorAll('.concept-form-label')].map((label) => label.textContent);
  // What these tests' owner records about concepts. The app has no list of its own.
  beforeEach(() => startingAttributes.set(['in my words', 'exam']));
  afterEach(() => startingAttributes.set([]));
  const write = (name: string, value: string) => { act(() => part(name).focus()); fireEvent.change(part(name), { target: { value } }); };

  it('a new name in [[ ]] opens the attributes its owner chose, and any they add, which become its page', async () => {
    const createConcept = vi.fn(async (_details: unknown) => ({ id: 30, name: 'Bellman-Ford' }) as Concept);
    const entries = [
      { id: 2, parent_id: null, name: 'Graphs', entry_type: 'folder' as const, concept_id: null, sort_order: 0 },
      { id: 3, parent_id: 2, name: 'Heap', entry_type: 'concept' as const, concept_id: 9, sort_order: 0 },
    ];
    const known = [concepts[0], { ...concepts[1], attributes: [{ label: 'exam', value: 'likely' }, { label: 'uses', value: '[[c:7]]' }] }];
    const { container } = setup([block('a', '')], { createConcept, entries, concepts: known });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Compare with [[Bellman-Ford');
    expect(container.querySelector('.note-ghost-text')).toHaveTextContent(']]');
    expect(screen.getByRole('button', { name: 'Accept suggestion: New concept "Bellman-Ford"' })).toHaveTextContent('new concept');
    fireEvent.keyDown(input(), { key: 'Tab' });

    const form = screen.getByRole('group', { name: 'New concept: Bellman-Ford' });
    expect(labels(form)).toEqual(['in my words', 'exam', '+', 'in']);
    expect(part('in my words')).toHaveFocus();
    write('in my words', 'An algorithm for negative edge weights'); // nothing is guessed from it
    fireEvent.keyDown(part('in my words'), { key: 'Tab' });
    expect(part('exam')).toHaveFocus();
    expect(within(form).getAllByRole('option').map((option) => option.textContent)).toEqual(['likely']); // a value used before
    fireEvent.change(part('exam'), { target: { value: 'li' } });
    fireEvent.keyDown(part('exam'), { key: 'Tab' });

    // Any other attribute, by name: one used before is completed, a new one is just typed.
    expect(part('+')).toHaveFocus();
    expect(within(form).getAllByRole('option').map((option) => option.textContent)).toEqual(['uses']);
    fireEvent.change(part('+'), { target: { value: 'us' } });
    fireEvent.keyDown(part('+'), { key: 'Tab' });
    expect(part('uses')).toHaveFocus();
    fireEvent.change(part('uses'), { target: { value: '[[He', selectionStart: 4 } });
    fireEvent.keyDown(part('uses'), { key: 'Tab' });
    expect(part('uses')).toHaveValue('[[Heap]]');
    expect(part('folder')).toHaveAttribute('placeholder', 'Graphs'); // where Heap lives
    fireEvent.keyDown(part('uses'), { key: 'Tab' });
    fireEvent.change(part('+'), { target: { value: '3rd rule' } });
    expect(within(form).getByRole('status')).toHaveTextContent('A name starts with a letter');
    fireEvent.change(part('+'), { target: { value: 'fails when?' } });
    fireEvent.keyDown(part('+'), { key: 'Enter' });
    expect(labels(form)).toEqual(['in my words', 'exam', 'uses', 'fails when?', '+', 'in']);
    fireEvent.keyDown(part('fails when?'), { key: 'Backspace' }); // blank: takes it away again
    expect(labels(form)).toEqual(['in my words', 'exam', 'uses', '+', 'in']);
    write('notes', 'Runs V-1 rounds\nFinds negative cycles');
    expect(createConcept).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Create' })); });

    expect(createConcept).toHaveBeenCalledTimes(1);
    const made = createConcept.mock.calls[0][0] as { name: string; folder_name: string; blocks: NoteBlock[] };
    expect([made.name, made.folder_name]).toEqual(['Bellman-Ford', 'Graphs']);
    expect(made.blocks.map((item) => item.text)).toEqual(['in my words:: An algorithm for negative edge weights', 'exam:: li', 'uses:: [[c:9]]', 'Runs V-1 rounds', 'Finds negative cycles']);
    expect(screen.queryByRole('group', { name: /New concept/ })).not.toBeInTheDocument();
    await flush();
    expect(savedBlocks()?.map(({ text }) => text)).toEqual(['Compare with [[c:30]]']); // the line keeps the link; the page has the rest
  });

  it('starts a concept from just its name when no attributes were chosen', () => {
    startingAttributes.set([]);
    setup([block('a', '')], { createConcept: vi.fn() });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('[[Kahn');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(labels(screen.getByRole('group', { name: 'New concept: Kahn' }))).toEqual(['+', 'in']);
    expect(part('+')).toHaveFocus();
  });

  it('leaves out parts left blank, and moving on creates the concept too', async () => {
    const createConcept = vi.fn(async (_details: unknown) => ({ id: 31, name: 'Floyd-Warshall' }) as Concept);
    setup([block('a', 'Before'), block('b', '')], { createConcept });
    fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
    type('[[Floyd-Warshall');
    fireEvent.keyDown(input(), { key: 'Enter' });
    fireEvent.keyDown(part('in my words'), { key: 'Tab' });
    await act(async () => { fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!); });
    expect(createConcept).toHaveBeenCalledWith({ name: 'Floyd-Warshall', blocks: [], near: [] });
    await flush();
    expect(savedBlocks()?.map((item) => item.text)).toEqual(['Before', '[[c:31]]']);
  });

  it('switching to another window while writing a concept up does not create it', async () => {
    const createConcept = vi.fn();
    setup([block('a', '')], { createConcept });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('[[Floyd-Warshall');
    fireEvent.keyDown(input(), { key: 'Enter' });
    write('in my words', 'All pairs');
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    fireEvent.blur(part('in my words'));
    focus.mockRestore();
    expect(createConcept).not.toHaveBeenCalled();
    expect(part('in my words')).toHaveValue('All pairs');
  });

  it('a failed creation keeps what was written and can be tried again', async () => {
    const createConcept = vi.fn().mockRejectedValueOnce(new Error('Server is away')).mockRejectedValueOnce(new Error('Server is away')).mockResolvedValue({ id: 32, name: 'Kahn' });
    setup([block('a', '')], { createConcept });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('[[Kahn');
    fireEvent.keyDown(input(), { key: 'Enter' });
    write('in my words', 'Orders a graph');
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
      expect(createConcept).toHaveBeenCalledTimes(attempt);
      expect(screen.getByRole('alert')).toHaveTextContent('Server is away');
      expect(part('in my words')).toHaveValue('Orders a graph');
    }
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });

  it('offers close spellings first; Cancel keeps the name as plain text', async () => {
    const createConcept = vi.fn();
    setup([block('a', '')], { createConcept });
    fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
    type('Pop the [[priority queues');
    expect(screen.getByRole('button', { name: 'Accept suggestion: Priority queue' })).toHaveTextContent('→ Priority queue');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    fireEvent.keyDown(input(), { key: 'Enter' });

    const form = screen.getByRole('group', { name: 'New concept: priority queues' });
    expect(within(form).getByRole('button', { name: 'Priority queue' })).toBeInTheDocument(); // "Did you mean"
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(createConcept).not.toHaveBeenCalled();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(input()).toHaveValue('Pop the [[priority queues]]');

    // The unlinked name stays clickable: its lines offer the close match, which links the existing concept.
    fireEvent.blur(input());
    fireEvent.mouseDown(screen.getByRole('button', { name: 'priority queues' }));
    expect(screen.queryByRole('textbox', { name: 'Bullet text' })).not.toBeInTheDocument(); // pressing it doesn't start editing the line
    fireEvent.click(screen.getByRole('button', { name: 'priority queues' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'New concept: priority queues' })).getByRole('button', { name: 'Priority queue' }));
    await flush();
    expect(savedBlocks()?.[0].text).toBe('Pop the [[c:7]]');
    expect(createConcept).not.toHaveBeenCalled();
  });

  it('shows relation bullets with their type and saves through the given save function', async () => {
    const save = vi.fn(async () => undefined);
    setup([block('a', 'uses:: [[c:9]] — for the frontier'), block('b', 'Plain')], { save });
    expect(bullets()[0].querySelector('.note-attribute')).toHaveTextContent(/^uses$/);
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
      expect(within(menu).getAllByRole('option').map((option) => option.textContent)).toEqual(expect.arrayContaining(['/newa new concept page', '/addadd to a concept', '/linklink a concept by name', '/in my words', '/exam']));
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

    it('/new shows the chosen attributes; what is written is saved in the note, and Create sends it', async () => {
      const onPromote = vi.fn(async () => ({ id: 3, name: 'Day', folder_id: null, sort_order: 0, created_at: '', updated_at: '', blocks: [block('a', '→ [[c:7]]'), line('n', 'Next')] }));
      journal([line('a', ''), line('n', 'Next')], onPromote);
      fireEvent.mouseDown(text(0));
      type('/new Kahn');
      const form = screen.getByRole('group', { name: 'New concept: Kahn' });
      expect(labels(form)).toEqual(['in my words', 'exam', '+']);
      expect(within(form).getByRole('button', { name: 'Write notes' })).toBeInTheDocument();
      expect(input()).toHaveValue('Kahn');
      // The ◇ line and what's written under it are marked together; other lines aren't.
      expect(bullets().map((item) => item.classList.contains('concept-own'))).toEqual([true, false]);
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(part('in my words')).toHaveFocus();
      write('in my words', 'Orders a graph by $O(V+E)$ removals');
      fireEvent.keyDown(part('in my words'), { key: 'Tab' });
      expect(screen.getByRole('textbox', { name: 'in my words' }).querySelector('.katex, math')).not.toBeNull(); // maths, once you leave it
      fireEvent.keyDown(part('exam'), { key: 'Tab' }); // left blank
      fireEvent.change(part('+'), { target: { value: 'needs' } });
      fireEvent.keyDown(part('+'), { key: 'Enter' });
      expect(part('needs')).toHaveFocus();
      write('needs', '[[Heap]]');
      act(() => part('folder').focus());
      expect(screen.getByRole('textbox', { name: 'needs' }).querySelector('.note-concept')).toHaveTextContent('Heap'); // a link, once you leave it
      expect(part('folder')).toHaveAttribute('placeholder', 'Graph Algorithms'); // where Heap lives
      fireEvent.change(part('folder'), { target: { value: 'alg' } });
      fireEvent.keyDown(part('folder'), { key: 'Enter' });
      expect(part('folder')).toHaveValue('Algorithms');
      expect(screen.getByRole('button', { name: 'Create' })).toHaveFocus(); // Enter again creates it

      // Its notes are ordinary lines, with everything a line can do.
      fireEvent.click(within(form).getByRole('button', { name: 'Write notes' }));
      expect(input()).toHaveFocus();
      type('Ready vertices wait in a queue');
      await flush();
      expect(savedBlocks()?.map((item) => [item.text, item.depth])).toEqual([
        ['Kahn concept{Algorithms}', 0], ['in my words:: Orders a graph by $O(V+E)$ removals', 1], ['needs:: [[c:9]]', 1], ['Ready vertices wait in a queue', 1], ['Next', 0],
      ]);
      expect(onPromote).not.toHaveBeenCalled();

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
      expect(onPromote).toHaveBeenCalledTimes(1);
      expect(onPromote).toHaveBeenCalledWith('a', { kind: 'concept', name: 'Kahn', folder_name: 'Algorithms', auto: false });
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
      expect(input()).toHaveValue('→ [[Priority queue]]'); // the link left behind, with the cursor after it
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect(bullets().map((item) => item.textContent)).toEqual(['→ Priority queue', 'Next']);
    });

    it('lines saved before show on their labels, whatever they are called, and nothing written is lost or moved', async () => {
      const onPromote = vi.fn(async () => undefined);
      const before = [line('a', 'Prim concept{Graph Algorithms}', 'send'), line('s', 'Grows a tree', undefined, 1), line('u', 'exam:: no', undefined, 1), line('w', 'uses:: [[c:7]] — to pick the closest', undefined, 1), line('v', 'uses:: [[c:9]]', undefined, 1), line('d', 'Dense graphs', undefined, 1), line('e', 'use an array', undefined, 2), line('k', 'type:: algorithm', undefined, 1), line('n', 'Next')];
      journal(before, onPromote);
      // While you're elsewhere it shows only what's filled in; a click on it opens the rest.
      expect(labels(screen.getByRole('group'))).toEqual(['exam', 'uses', 'type']);
      expect([part('exam'), part('type'), part('folder')].map((item) => item.value)).toEqual(['no', 'algorithm', 'Graph Algorithms']);
      expect(part('uses')).toHaveTextContent('Priority queue — to pick the closest');
      // A plain line, a second one of the same name and nested lines are its notes.
      expect(bullets().map((item) => item.querySelector('.note-text')?.textContent)).toEqual(['Prim', 'Grows a tree', 'usesHeap', 'Dense graphs', 'use an array', 'Next']);

      fireEvent.mouseDown(screen.getByRole('group'));
      expect(part('in my words')).toHaveFocus(); // its first blank one
      expect(labels(screen.getByRole('group'))).toEqual(['in my words', 'exam', 'uses', 'type', '+']);
      write('exam', '');
      write('in my words', 'Cheapest tree');
      await flush();
      expect(savedBlocks()?.map((item) => item.text)).toEqual(['Prim concept{Graph Algorithms}', 'in my words:: Cheapest tree', 'Grows a tree', 'uses:: [[c:7]] — to pick the closest', 'uses:: [[c:9]]', 'Dense graphs', 'use an array', 'type:: algorithm', 'Next']);
      await act(async () => { fireEvent.mouseDown(text(5)); });
      expect(onPromote).toHaveBeenCalledWith('a', expect.objectContaining({ name: 'Prim', folder_name: 'Graph Algorithms' }));
    });

    it('moves between the labelled lines with the keys, and stays unsent while you are in any of them', async () => {
      const onPromote = vi.fn(async () => undefined);
      journal([line('a', 'Prim', 'send'), line('n', 'Next')], onPromote);
      fireEvent.mouseDown(text(0));
      fireEvent.keyDown(input(), { key: 'Enter' }); // doesn't split the name
      expect(part('in my words')).toHaveFocus();
      fireEvent.keyDown(part('in my words'), { key: 'ArrowUp' });
      expect(input()).toHaveValue('Prim');
      fireEvent.keyDown(input(), { key: 'ArrowDown' });
      fireEvent.keyDown(part('in my words'), { key: 'Enter' });
      expect(part('exam')).toHaveFocus();
      fireEvent.keyDown(part('exam'), { key: 'Tab', shiftKey: true });
      expect(part('in my words')).toHaveFocus();
      act(() => part('+').focus());
      fireEvent.keyDown(part('+'), { key: 'Tab' });
      expect(input()).toHaveValue(''); // its first note
      fireEvent.keyDown(input(), { key: 'Backspace' }); // nothing in it: back up to the labels
      expect(part('+')).toHaveFocus();
      fireEvent.keyDown(part('+'), { key: 'Tab' });
      fireEvent.keyDown(input(), { key: 'Tab' }); // no notes: on to the folder
      expect(part('folder')).toHaveFocus();
      fireEvent.change(part('folder'), { target: { value: 'Trees' } });
      expect(screen.getByRole('option')).toHaveTextContent('Treesnew folder');
      fireEvent.keyDown(part('folder'), { key: 'Tab' });
      expect(screen.getByRole('button', { name: 'Create' })).toHaveFocus();
      fireEvent.keyDown(part('folder'), { key: 'ArrowUp' });
      expect(part('+')).toHaveFocus();
      await flush();
      expect(onPromote).not.toHaveBeenCalled();
      await act(async () => { fireEvent.keyDown(part('folder'), { key: 'Enter', ctrlKey: true }); });
      expect(onPromote).toHaveBeenCalledWith('a', { kind: 'concept', name: 'Prim', folder_name: 'Trees', auto: false });
    });

    it('Cancel turns a new concept back into ordinary lines, keeping what was written', async () => {
      const onPromote = vi.fn(async () => undefined);
      journal([line('a', 'Prim concept{Graph Algorithms}', 'send'), line('s', 'Grows a tree', undefined, 1), line('n', 'Next')], onPromote);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
      await moveOn(2);
      expect(savedBlocks()).toEqual([line('a', 'Prim'), line('s', 'Grows a tree', undefined, 1), line('n', 'Next')]);
      expect(onPromote).not.toHaveBeenCalled();
    });

    it('typing concept{ after the name, the older way, goes to the folder line', async () => {
      const onPromote = vi.fn(async () => undefined);
      journal([line('a', 'Hi', 'send'), line('b', 'Bye concept{}', 'send'), line('n', 'Next')], onPromote);
      fireEvent.mouseDown(text(0));
      type('Hi concept{');
      const folder = screen.getAllByRole('combobox', { name: 'folder' })[0];
      expect(folder).toHaveFocus();
      fireEvent.change(folder, { target: { value: 'gra' } });
      fireEvent.keyDown(folder, { key: 'Tab' });
      await moveOn(bullets().length - 2);
      expect(onPromote).toHaveBeenCalledWith('a', expect.objectContaining({ name: 'Hi', folder_name: 'Graph Algorithms' }));
      await moveOn(bullets().length - 1);
      expect(onPromote).toHaveBeenCalledWith('b', { kind: 'concept', name: 'Bye', folder_id: null, auto: true });
    });

    it('commands, flowcharts and nested lines work in its notes', async () => {
      journal([line('a', 'Prim', 'send'), line('n', 'Next')]);
      fireEvent.mouseDown(screen.getByRole('group'));
      act(() => part('+').focus());
      fireEvent.keyDown(part('+'), { key: 'Tab' });
      type('/requires');
      fireEvent.keyDown(input(), { key: 'Tab' }); // a new attribute, made by naming it
      expect(input()).toHaveValue('/requires: ');
      type('/requires: [[Heap]]');
      input().setSelectionRange(19, 19);
      fireEvent.keyDown(input(), { key: 'Enter' });
      type('/flowchart Prim');
      expect(screen.queryByRole('listbox', { name: 'Commands' })).not.toBeInTheDocument(); // a flowchart, not an attribute called that
      input().setSelectionRange(15, 15);
      fireEvent.keyDown(input(), { key: 'Enter' });
      type('Pick a vertex');
      await flush();
      expect(savedBlocks()?.map((item) => [item.text, item.depth])).toEqual([['Prim', 0], ['requires:: [[c:9]]', 1], ['flowchart:: Prim', 1], ['Pick a vertex', 2], ['Next', 0]]);
    });

    it('Tab on a ◇ name that is already a concept adds to it instead', () => {
      journal([line('a', '', 'send')]);
      fireEvent.mouseDown(text(0));
      type('heap');
      expect(screen.getByText('You already have “Heap”.')).toBeInTheDocument(); // said once, on the last line
      expect(screen.queryByRole('button', { name: /^Accept: / })).not.toBeInTheDocument();
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(within(bullets()[0]).getByRole('img', { name: 'Add-to-concept line' })).toBeInTheDocument();
      expect(input()).toHaveValue('Heap');
    });

    it('a name you already have: the last line says so and adds what was written to that concept', async () => {
      const onPromote = vi.fn(async () => undefined);
      journal([line('a', 'heap', 'send'), line('w', 'in my words:: Parent first', undefined, 1), line('c', 'Sift down is O(log n)', undefined, 1), line('n', 'Next')], onPromote);
      expect(screen.getByText('You already have “Heap”.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument();
      await moveOn(0);
      await moveOn(bullets().length - 1);
      expect(onPromote).not.toHaveBeenCalled(); // moving on doesn't decide it for you
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add to it' })); });
      expect(onPromote).toHaveBeenCalledWith('a', { kind: 'concept_addition', concept_id: 9 });
      expect(savedBlocks()?.map((item) => item.text)).toEqual(['heap', 'in my words:: Parent first', 'Sift down is O(log n)', 'Next']);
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
      journal([line('a', 'Tree concept{}', 'send'), line('s', 'A summary', undefined, 1), line('c', 'A detail', undefined, 1)], onPromote);
      fireEvent.mouseDown(text(2));
      input().setSelectionRange(8, 8);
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

  describe('attributes in the / menu', () => {
    it('offers the ones chosen or used, makes a new one from any name, and stores name:: value', async () => {
      const save = vi.fn(async (_blocks: NoteBlock[]) => undefined);
      const known = [concepts[0], { ...concepts[1], attributes: [{ label: 'uses', value: '[[c:7]]' }] }];
      setup([{ ...block('a', ''), style: 'text' }, { ...block('b', ''), style: 'text' }], { freeText: true, save, concepts: known });
      fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
      const menu = () => screen.getByRole('listbox', { name: 'Commands' });
      const commands = () => within(menu()).getAllByRole('option').map((option) => option.querySelector('.slash-menu-command')?.textContent);
      type('/');
      expect(menu()).not.toHaveTextContent('/new'); // only the journal sends
      expect(commands()).toEqual(['/link', '/flowchart', '/in my words', '/exam', '/uses']); // nothing the owner didn't choose or write
      type('/us');
      expect(within(menu()).getAllByRole('option').map((option) => option.textContent)).toEqual(['/uses', '/usa new attribute']);
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('/uses: ');
      type('/uses: [[Heap]]');
      expect(document.querySelector('.note-attribute-typed')).toHaveTextContent('/uses:'); // marked while it's written
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect(bullets()[0].querySelector('.note-attribute')).toHaveTextContent(/^uses$/);

      fireEvent.mouseDown(bullets()[1].querySelector('.note-text')!);
      type('/where I saw it');
      fireEvent.keyDown(input(), { key: 'Enter' });
      type('/where I saw it: lecture 4');
      fireEvent.keyDown(input(), { key: 'Escape' });
      expect(bullets()[1].querySelector('.note-attribute')).toHaveTextContent('where I saw it');
      await flush();
      expect(save.mock.calls.at(-1)?.[0].map((item) => item.text)).toEqual(['uses:: [[c:9]]', 'where I saw it:: lecture 4']);
    });

    it('still takes the older /uses [[ without a colon, keeping the cursor where you were', async () => {
      setup([{ ...block('a', ''), style: 'text' }], { freeText: true });
      fireEvent.mouseDown(bullets()[0].querySelector('.note-text')!);
      fireEvent.change(input(), { target: { value: '/uses [[He', selectionStart: 10, selectionEnd: 10 } });
      expect(input()).toHaveValue('/uses: [[He');
      expect(input().selectionStart).toBe(11);
      fireEvent.keyDown(input(), { key: 'Tab' });
      expect(input()).toHaveValue('/uses: [[Heap]]');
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
      expect(within(menu()!).getAllByRole('option').map((option) => option.textContent)).toEqual(['/flowcharta flowchart from the steps under it', '/fla new attribute']);
      expect(input()).toHaveClass('note-input-command');
      fireEvent.keyDown(input(), { key: 'Escape' });
      fireEvent.keyDown(input(), { key: 'Escape' });

      fireEvent.click(screen.getByTestId('drawing')); // opens the step line: the flowchart's lines are shown
      expect(input()).toHaveValue('');
      type('/');
      const options = within(menu()!).getAllByRole('option').map((option) => option.querySelector('.slash-menu-command')?.textContent);
      expect(options).toEqual(expect.arrayContaining(['/start', '/decision', '/io', '/stop', '/link']));
      expect(menu()).not.toHaveTextContent('/exam'); // no attributes inside a flowchart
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
      type('/uses: [[He');
      expect(pending()).toBe('[[He');
      expect(input()).not.toHaveClass('note-input-command'); // mid-line: colour only, so the caret stays where the text is
      type('/uses: [[Heap]] for the frontier');
      expect(pending()).toBeNull(); // done: only the attribute's name keeps its mark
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
      type('/ex');
      fireEvent.mouseDown(within(menu()!).getByRole('option', { name: /\/exam/ }));
      expect(input()).toHaveValue('/exam: ');
      expect(menu()).toBeNull(); // now what you want to record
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
