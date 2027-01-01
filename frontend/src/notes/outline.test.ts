import { describe, expect, it } from 'vitest';

import type { Concept, NoteBlock } from '../types';
import {
  attributeEnd,
  attributeLine,
  completionSuffix,
  indent,
  flowchartEnd,
  findsStep,
  flowStepNames,
  flowTokens,
  flowchartLine,
  flowchartOwner,
  linkOptions,
  linkQuery,
  matchConcepts,
  mergeIntoPrevious,
  move,
  normalize,
  outdent,
  plainName,
  relationParts,
  segments,
  similarConcepts,
  split,
  toEditable,
  toggleCollapsed,
  toStored,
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

  it('splits at the caret: a line with lines under it continues into them, even one saved as folded', () => {
    const atParent = split(outline, 0, 1);
    expect(atParent.blocks[0].text).toBe('A');
    expect(atParent.blocks[1]).toMatchObject({ text: '', depth: 1 });
    expect(atParent.focus).toBe(1);

    const folded = split(toggleCollapsed(outline, 1), 1, 0);
    expect(folded.focus).toBe(2);
    expect(folded.blocks[2]).toMatchObject({ text: 'B', depth: 2 });
    expect(folded.blocks[1].text).toBe('');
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

  it('splits text into plain, linked and unlinked parts, leaving asterisks as they are', () => {
    expect(segments('Use a **min** *heap* via [[c:9]], not [[Stack]] or [[c:42]]', byId)).toEqual([
      { kind: 'text', text: 'Use a **min** *heap* via ' },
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
  it('shows attributes, whatever their names, as slash lines, and stores them as name:: value', () => {
    const concepts = [concept(7, 'Priority queue'), concept(9, 'Heap')];
    const byId = new Map(concepts.map((item) => [item.id, item]));
    const byName = new Map(concepts.map((item) => [item.name.toLowerCase(), item]));
    const heap = concepts.find((item) => item.name === 'Heap')!;
    expect(toEditable(`uses:: [[c:${heap.id}]] — for the frontier`, byId)).toBe('/uses: [[Heap]] — for the frontier');
    expect(toEditable('exam:: likely', byId)).toBe('/exam: likely');
    expect(toEditable('Où on le voit:: partout', byId)).toBe('/Où on le voit: partout');
    expect(toStored('/exam: likely', byName)).toBe('exam:: likely');
    expect(toStored('/why it matters: speed', byName)).toBe('why it matters:: speed');
    expect(toStored('/uses: [[Heap]]', byName)).toBe(`uses:: [[c:${heap.id}]]`);
    expect(toStored('/uses [[Heap]] — for the frontier', byName)).toBe(`uses:: [[c:${heap.id}]] — for the frontier`);
    expect(toStored('/is a [[Heap]]', byName)).toBe(`is a:: [[c:${heap.id}]]`);
    expect(toStored('/algorithm', byName)).toBe('/algorithm'); // no colon: not an attribute, and no name is special
    expect(toStored('/exam:', byName)).toBe('/exam:'); // until something follows, it's still being typed
    expect(toStored('/io [[Heap]]', byName)).toBe('/io [[c:9]]'); // a flowchart step
    expect(toEditable('std::vector is fast', byId)).toBe('std::vector is fast');
    expect(attributeEnd('/exam: likely')).toBe(6);
    expect(attributeEnd('exam likely')).toBe(0);
    expect(toStored('/uses nothing linked', byName)).toBe('/uses nothing linked');
    expect(toStored('/flowchart How it runs', byName)).toBe('flowchart:: How it runs');
    expect(toEditable('flowchart:: How it runs', byId)).toBe('/flowchart How it runs');
    expect(flowchartLine('flowchart:: How it runs')).toBe('How it runs');
    expect(attributeLine('flowchart:: Heap [[c:9]] use')).toBeNull(); // a flowchart line is not an attribute
    const page = [b('s', 0), { ...b('f', 0), text: 'flowchart:: Steps' }, b('a', 1), b('y', 2), b('n', 0)];
    expect([flowchartOwner(page, 2), flowchartOwner(page, 3), flowchartOwner(page, 4)]).toEqual([1, 1, null]);
    expect(flowchartEnd(page, 1)).toBe(4);
  });

  it('reads any name:: as an attribute, and gives none a meaning', () => {
    expect(attributeLine('uses:: [[c:4]] — to pick the closest node')).toEqual({ label: 'uses', rest: '[[c:4]] — to pick the closest node' });
    expect(attributeLine('contrasts_with :: [[Bellman-Ford]]')?.label).toBe('contrasts with');
    expect(attributeLine('When does it fail?:: negative edges')).toEqual({ label: 'When does it fail?', rest: 'negative edges' });
    expect(attributeLine('type:: algorithm')).toEqual({ label: 'type', rest: 'algorithm' });
    expect(attributeLine('exam::')).toEqual({ label: 'exam', rest: '' });
    expect(attributeLine('std::vector')).toBeNull();
    expect(attributeLine('Plain [[c:4]] bullet')).toBeNull();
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
  it('reads inline and display LaTeX, and keeps prices and \$ as text', () => {
    expect(segments('Euler: $e^{i\pi}+1=0$ and $$\int_0^1 x\,dx$$', none)).toEqual([
      { kind: 'text', text: 'Euler: ' },
      { kind: 'math', tex: 'e^{i\pi}+1=0', display: false },
      { kind: 'text', text: ' and ' },
      { kind: 'math', tex: '\int_0^1 x\,dx', display: true },
    ]);
    expect(segments('Area is $a*b$, not $5 and $10', none)).toEqual([
      { kind: 'text', text: 'Area is ' },
      { kind: 'math', tex: 'a*b', display: false },
      { kind: 'text', text: ', not $5 and $10' },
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

  it('reads a relationship bullet', () => {
    expect(relationParts('contrasts with:: [[c:4]] — greedy')).toEqual({ type: 'contrasts with', targetId: 4 });
    expect(relationParts('uses:: [[Heap]]')).toBeNull();
  });
});


describe('flowchart lines, coloured like code', () => {
  it('splits a branch into its label, arrows and a back to', () => {
    expect(flowTokens('yes -> Move high -> back to middle', true).map((token) => token.kind)).toEqual(['label', 'arrow', 'text', 'arrow', 'back']);
    expect(flowTokens('FAIL (failure) -> Fix it', true)[0]).toEqual({ kind: 'label', text: 'FAIL (failure)', tone: 'no' });
    expect(flowTokens('Set low -> Look at the middle', false).map((token) => token.kind)).toEqual(['text', 'arrow', 'text']); // not a branch: no label
  });

  it('checks that back to finds a step', () => {
    const names = flowStepNames([{ text: 'Set low and high -> Look at the middle', depth: 1 }, { text: 'Is it the target?', depth: 1 }, { text: 'yes -> Found it', depth: 2 }]);
    expect(names).toEqual(['set low and high', 'look at the middle', 'is it the target?', 'found it']); // the first of a chain, but not the label
    expect(findsStep('middle', names)).toBe(true);
    expect(findsStep('the end', names)).toBe(false);
  });
});
