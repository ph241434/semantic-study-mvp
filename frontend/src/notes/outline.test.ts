import { describe, expect, it } from 'vitest';

import type { Concept, NoteBlock } from '../types';
import {
  completionSuffix,
  guessSendKind,
  indent,
  linkOptions,
  linkQuery,
  matchConcepts,
  mergeIntoPrevious,
  move,
  normalize,
  outdent,
  plainName,
  relationParts,
  relationPrefix,
  segments,
  similarConcepts,
  split,
  toEditable,
  toggleCollapsed,
  toStored,
  typeFromSummary,
  visibleIndices,
} from './outline';

const b = (id: string, depth: number, text = id, collapsed = false): NoteBlock => ({ id, text, depth, collapsed });
const shape = (blocks: NoteBlock[]) => blocks.map((block) => `${'-'.repeat(block.depth)}${block.id}`);
const concept = (id: number, name: string) => ({ id, name } as Concept);

describe('outline structure', () => {
  // A
  // -B
  // --C
  // D
  const outline = [b('A', 0), b('B', 1), b('C', 2), b('D', 0)];

  it('indents a bullet with its children under the bullet above, opening that bullet', () => {
    expect(shape(indent(outline, 3))).toEqual(['A', '-B', '--C', '-D']);
    expect(shape(indent(outline, 1))).toEqual(shape(outline)); // already as deep as it can go
    expect(indent(outline, 0)).toBe(outline);
    const collapsed = toggleCollapsed(outline, 0);
    expect(indent(collapsed, 3)[0].collapsed).toBe(false);
  });

  it('outdents a bullet with its children', () => {
    expect(shape(outdent(outline, 1))).toEqual(['A', 'B', '-C', 'D']);
    expect(outdent(outline, 0)).toBe(outline);
  });

  it('moves a bullet and its children past a sibling, never out of its parent', () => {
    expect(shape(move(outline, 3, -1))).toEqual(['D', 'A', '-B', '--C']);
    expect(shape(move(outline, 0, 1))).toEqual(['D', 'A', '-B', '--C']);
    expect(move(outline, 1, -1)).toBe(outline); // first child: no earlier sibling
    expect(move(outline, 3, 1)).toBe(outline);
  });

  it('hides the children of a collapsed bullet', () => {
    expect(visibleIndices(outline)).toEqual([0, 1, 2, 3]);
    expect(visibleIndices(toggleCollapsed(outline, 1))).toEqual([0, 1, 3]);
    expect(visibleIndices(toggleCollapsed(outline, 0))).toEqual([0, 3]);
    expect(visibleIndices(toggleCollapsed(outline, 3))).toEqual([0, 1, 2, 3]); // nothing to hide
  });

  it('splits at the caret: first child when children show, otherwise after the children', () => {
    const atParent = split(outline, 0, 1);
    expect(atParent.blocks[0].text).toBe('A');
    expect(atParent.blocks[1]).toMatchObject({ text: '', depth: 1 });
    expect(atParent.focus).toBe(1);

    const collapsed = split(toggleCollapsed(outline, 1), 1, 0);
    expect(collapsed.focus).toBe(3);
    expect(collapsed.blocks[3]).toMatchObject({ text: 'B', depth: 1 });
    expect(collapsed.blocks[1].text).toBe('');
  });

  it('merges into the previous bullet and keeps the structure valid', () => {
    const merged = mergeIntoPrevious(outline, 1, 0);
    expect(merged.caret).toBe(1);
    expect(merged.blocks.map((block) => block.text)).toEqual(['AB', 'C', 'D']);
    expect(shape(merged.blocks)).toEqual(['A', '-C', 'D']);
  });

  it('never lets a bullet skip an indent level', () => {
    expect(shape(normalize([b('A', 2), b('B', 4), b('C', 1)]))).toEqual(['A', '-B', '-C']);
  });
});

describe('outline text', () => {
  const concepts = [concept(7, 'Priority queue'), concept(9, 'Heap')];
  const byId = new Map(concepts.map((item) => [item.id, item]));
  const byName = new Map(concepts.map((item) => [item.name.toLowerCase(), item]));

  it('stores concept links by id and shows them by their current name', () => {
    expect(toStored('Pop the [[priority queue]] and the [[Stack]]', byName)).toBe('Pop the [[c:7]] and the [[Stack]]');
    expect(toEditable('Pop the [[c:7]] then [[c:42]]', byId)).toBe('Pop the [[Priority queue]] then [[c:42]]');
    expect(toEditable(toStored('[[Heap]]', byName), byId)).toBe('[[Heap]]');
  });

  it('splits text into plain, bold, italic, linked and unlinked parts', () => {
    expect(segments('Use a **min** *heap* via [[c:9]], not [[Stack]] or [[c:42]]', byId)).toEqual([
      { kind: 'text', text: 'Use a ' },
      { kind: 'bold', text: 'min' },
      { kind: 'text', text: ' ' },
      { kind: 'italic', text: 'heap' },
      { kind: 'text', text: ' via ' },
      { kind: 'concept', id: 9, name: 'Heap' },
      { kind: 'text', text: ', not ' },
      { kind: 'unlinked', text: 'Stack' },
      { kind: 'text', text: ' or ' },
      { kind: 'unlinked', text: 'Missing concept' },
    ]);
  });

  it('finds the [[ query before the caret and matches concepts by prefix first', () => {
    expect(linkQuery('See [[pri', 9)).toEqual({ start: 4, query: 'pri' });
    expect(linkQuery('See [[Heap]] done', 17)).toBeNull();
    expect(matchConcepts([...concepts, concept(3, 'Min heap')], 'heap').map((item) => item.name)).toEqual(['Heap', 'Min heap']);
  });
});

describe('concept pages', () => {
  it('reads relation bullets only when they link a concept', () => {
    expect(relationPrefix('uses:: [[c:4]] — to pick the closest node')).toEqual({ label: 'USES', rest: '[[c:4]] — to pick the closest node' });
    expect(relationPrefix('contrasts_with :: [[Bellman-Ford]]')?.label).toBe('CONTRASTS WITH');
    expect(relationPrefix('Note:: no link here')).toBeNull();
    expect(relationPrefix('Plain [[c:4]] bullet')).toBeNull();
  });

  it('suggests existing concepts a new name probably means', () => {
    const existing = [concept(1, 'Priority queue'), concept(2, 'Bellman-Ford'), concept(3, 'Heap'), concept(4, 'Graph')];
    expect(similarConcepts(existing, 'priority queues').map((item) => item.name)).toEqual(['Priority queue']);
    expect(similarConcepts(existing, 'Bellman Ford').map((item) => item.name)).toEqual(['Bellman-Ford']);
    expect(similarConcepts(existing, 'Bellmann-Ford').map((item) => item.name)).toEqual(['Bellman-Ford']);
    expect(similarConcepts(existing, 'Topological sort')).toEqual([]);
    expect(similarConcepts(existing, 'Heaps').map((item) => item.name)).toEqual(['Heap']);
    expect(similarConcepts(existing, 'Map')).toEqual([]); // short names only match exactly
  });
});

describe('math', () => {
  const none = new Map<number, Concept>();
  it('reads inline and display LaTeX before bold and italic, and keeps prices and \$ as text', () => {
    expect(segments('Euler: $e^{i\pi}+1=0$ and $$\int_0^1 x\,dx$$', none)).toEqual([
      { kind: 'text', text: 'Euler: ' },
      { kind: 'math', tex: 'e^{i\pi}+1=0', display: false },
      { kind: 'text', text: ' and ' },
      { kind: 'math', tex: '\int_0^1 x\,dx', display: true },
    ]);
    expect(segments('**Area** is $a*b$, *not* $5 and $10', none)).toEqual([
      { kind: 'bold', text: 'Area' },
      { kind: 'text', text: ' is ' },
      { kind: 'math', tex: 'a*b', display: false },
      { kind: 'text', text: ', ' },
      { kind: 'italic', text: 'not' },
      { kind: 'text', text: ' $5 and $10' },
    ]);
    expect(segments('Costs \$3, see $x$', none)).toEqual([
      { kind: 'text', text: 'Costs $3, see ' },
      { kind: 'math', tex: 'x', display: false },
    ]);
  });
});

describe('journal: links to notes and flowcharts, and special bullets', () => {
  const byId = new Map([[7, { id: 7, name: 'Priority queue' } as Concept], [9, { id: 9, name: 'Heap' } as Concept]]);
  const items = { notes: new Map([[5, 'Lecture 3']]), flowcharts: new Map([[3, 'Dijkstra']]) };
  const b = (id: string, text: string, depth = 0): NoteBlock => ({ id, text, depth, collapsed: false });

  it('renders [[n:id]] and [[f:id]] as item chips, and leaves them alone when storing', () => {
    expect(segments('→ [[n:5]] and [[f:3]]', byId, items)).toEqual([
      { kind: 'text', text: '→ ' },
      { kind: 'item', item: 'note', id: 5, name: 'Lecture 3' },
      { kind: 'text', text: ' and ' },
      { kind: 'item', item: 'flowchart', id: 3, name: 'Dijkstra' },
    ]);
    expect(toStored('→ [[n:5]] and [[f:3]]', new Map())).toBe('→ [[n:5]] and [[f:3]]');
  });

  it('guesses what a special bullet is from its text and the bullets under it', () => {
    expect(guessSendKind([b('a', 'Bellman-Ford'), b('b', 'Relaxes every edge', 1)], 0, byId)).toEqual({ kind: 'concept' });
    expect(guessSendKind([b('a', 'More on [[c:9]]'), b('b', 'Sift down is O(log n)', 1)], 0, byId)).toEqual({ kind: 'concept_addition', conceptId: 9 });
    expect(guessSendKind([b('a', 'Run the algorithm'), b('b', '1. Set distances', 1), b('c', '2. Relax edges', 1)], 0, byId)).toEqual({ kind: 'flowchart' });
    expect(guessSendKind([b('a', 'How to run Dijkstra by hand'), b('b', 'Pick the nearest', 1), b('c', 'Relax its edges', 1)], 0, byId)).toEqual({ kind: 'flowchart' });
    expect(guessSendKind([b('a', 'The lecturer said negative edges break the greedy choice entirely')], 0, byId)).toEqual({ kind: 'note' });
  });

  it('gives a bullet a plain name: concepts by name, formatting and item links dropped', () => {
    expect(plainName('**Notes** on [[c:7]] → [[n:5]]', byId)).toBe('Notes on Priority queue');
    expect(plainName('[[Bellman-Ford]]', byId)).toBe('Bellman-Ford');
  });
});

describe('[[ completion and new concept details', () => {
  const concepts = [{ id: 7, name: 'Priority queue' }, { id: 9, name: 'Heap' }, { id: 4, name: "Dijkstra's Algorithm" }] as Concept[];

  it('suggests names starting with the query, then containing it, then close spellings, then a new concept', () => {
    expect(linkOptions(concepts, '', true)).toEqual([]);
    expect(linkOptions(concepts, 'he', true).map((option) => (option.kind === 'concept' ? option.concept.name : `+${option.name}`))).toEqual(['Heap', '+he']);
    expect(linkOptions(concepts, 'priority queues', true).map((option) => (option.kind === 'concept' ? option.concept.name : `+${option.name}`))).toEqual(['Priority queue', '+priority queues']);
    expect(linkOptions(concepts, 'heap', true).map((option) => option.kind)).toEqual(['concept']); // already a concept
    // A longer new name merely containing an existing one offers the new concept first.
    expect(linkOptions([...concepts, { id: 3, name: 'Algorithm' } as Concept], 'Johnson Test Algorithm', true).map((option) => (option.kind === 'concept' ? option.concept.name : `+${option.name}`)))
      .toEqual(['+Johnson Test Algorithm', 'Algorithm']);
    expect(linkOptions(concepts, 'zzz', false)).toEqual([]);
  });

  it('fades in the rest of a name only when the query starts it', () => {
    expect(completionSuffix({ kind: 'concept', concept: concepts[2] }, 'dijk')).toBe("stra's Algorithm]]");
    expect(completionSuffix({ kind: 'concept', concept: concepts[2] }, 'algo')).toBeNull();
    expect(completionSuffix({ kind: 'create', name: 'Bellman-Ford' }, 'Bellman-Ford')).toBe(']]');
  });

  it('reads a relationship bullet and a type named in a summary', () => {
    expect(relationParts('contrasts with:: [[c:4]] — greedy')).toEqual({ type: 'contrasts with', targetId: 4 });
    expect(relationParts('uses:: [[Heap]]')).toBeNull();
    expect(typeFromSummary('An algorithm for negative edges')).toBe('algorithm');
    expect(typeFromSummary('the theorem that bounds it')).toBe('theorem');
    expect(typeFromSummary('Relaxes every edge')).toBe('concept');
  });
});
