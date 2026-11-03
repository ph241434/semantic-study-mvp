import { describe, expect, it } from 'vitest';

import type { Concept, NoteBlock } from '../types';
import {
  indent,
  linkQuery,
  matchConcepts,
  mergeIntoPrevious,
  move,
  normalize,
  outdent,
  segments,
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
