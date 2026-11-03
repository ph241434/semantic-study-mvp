import type { Concept, NoteBlock } from '../types';

/**
 * An outline is a flat list of bullets, each with a depth: a bullet's children are the bullets right after it that
 * are deeper. Every helper here is pure and returns a new list, so the editor can treat the outline as plain state.
 */

export const MAX_DEPTH = 12;

let counter = 0;
export const newBlockId = () => `b${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const emptyBlock = (depth = 0): NoteBlock => ({ id: newBlockId(), text: '', depth, collapsed: false });

/** Index just past the bullet's last descendant. */
export function subtreeEnd(blocks: NoteBlock[], index: number): number {
  let end = index + 1;
  while (end < blocks.length && blocks[end].depth > blocks[index].depth) end += 1;
  return end;
}

export const hasChildren = (blocks: NoteBlock[], index: number) => blocks[index + 1]?.depth > blocks[index].depth;

/** Indices of the bullets that are shown: descendants of a collapsed bullet are hidden. */
export function visibleIndices(blocks: NoteBlock[]): number[] {
  const shown: number[] = [];
  let hiddenBelow = Infinity;
  blocks.forEach((block, index) => {
    if (block.depth > hiddenBelow) return;
    hiddenBelow = Infinity;
    shown.push(index);
    if (block.collapsed && hasChildren(blocks, index)) hiddenBelow = block.depth;
  });
  return shown;
}

/** A bullet can only sit one level below the one above it. */
export function normalize(blocks: NoteBlock[]): NoteBlock[] {
  let previous = -1;
  let changed = false;
  const next = blocks.map((block) => {
    const depth = Math.max(0, Math.min(block.depth, previous + 1, MAX_DEPTH));
    previous = depth;
    if (depth === block.depth) return block;
    changed = true;
    return { ...block, depth };
  });
  return changed ? next : blocks;
}

const shift = (blocks: NoteBlock[], index: number, delta: number) => {
  const end = subtreeEnd(blocks, index);
  return blocks.map((block, position) => (position >= index && position < end ? { ...block, depth: block.depth + delta } : block));
};

/** Tab: the bullet (with its children) becomes the last child of the bullet above it, which is expanded. */
export function indent(blocks: NoteBlock[], index: number): NoteBlock[] {
  if (index <= 0 || blocks[index].depth > blocks[index - 1].depth || blocks[index].depth >= MAX_DEPTH) return blocks;
  const next = shift(blocks, index, 1);
  const depth = next[index].depth;
  for (let parent = index - 1; parent >= 0; parent -= 1) {
    if (next[parent].depth === depth - 1) {
      if (next[parent].collapsed) next[parent] = { ...next[parent], collapsed: false };
      break;
    }
  }
  return next;
}

/** Shift+Tab: the bullet (with its children) moves up one level. */
export function outdent(blocks: NoteBlock[], index: number): NoteBlock[] {
  if (blocks[index].depth === 0) return blocks;
  return normalize(shift(blocks, index, -1));
}

function previousSibling(blocks: NoteBlock[], index: number): number | null {
  for (let position = index - 1; position >= 0; position -= 1) {
    if (blocks[position].depth < blocks[index].depth) return null;
    if (blocks[position].depth === blocks[index].depth) return position;
  }
  return null;
}

/** Alt+Shift+Up / Down: swap the bullet (with its children) with its neighbouring sibling. */
export function move(blocks: NoteBlock[], index: number, direction: -1 | 1): NoteBlock[] {
  if (direction === -1) {
    const sibling = previousSibling(blocks, index);
    if (sibling === null) return blocks;
    const end = subtreeEnd(blocks, index);
    return [...blocks.slice(0, sibling), ...blocks.slice(index, end), ...blocks.slice(sibling, index), ...blocks.slice(end)];
  }
  const end = subtreeEnd(blocks, index);
  if (end >= blocks.length || blocks[end].depth !== blocks[index].depth) return blocks;
  const siblingEnd = subtreeEnd(blocks, end);
  return [...blocks.slice(0, index), ...blocks.slice(end, siblingEnd), ...blocks.slice(index, end), ...blocks.slice(siblingEnd)];
}

export function toggleCollapsed(blocks: NoteBlock[], index: number): NoteBlock[] {
  return blocks.map((block, position) => (position === index ? { ...block, collapsed: !block.collapsed } : block));
}

/**
 * Enter: split the bullet at the caret. The text after the caret becomes a new bullet: the first child when the
 * bullet's children are showing, otherwise the next sibling after its children. Returns the new bullet's index.
 */
export function split(blocks: NoteBlock[], index: number, caret: number): { blocks: NoteBlock[]; focus: number } {
  const block = blocks[index];
  const before = block.text.slice(0, caret);
  const after = block.text.slice(caret);
  const openChildren = hasChildren(blocks, index) && !block.collapsed;
  const created = emptyBlock(openChildren ? block.depth + 1 : block.depth);
  created.text = after;
  const at = openChildren ? index + 1 : subtreeEnd(blocks, index);
  const next = blocks.slice();
  next[index] = { ...block, text: before };
  next.splice(at, 0, created);
  return { blocks: next, focus: at };
}

/** Enter at the very start of a bullet with text: an empty bullet opens above it. */
export function insertBefore(blocks: NoteBlock[], index: number): NoteBlock[] {
  const next = blocks.slice();
  next.splice(index, 0, emptyBlock(blocks[index].depth));
  return next;
}

/** Backspace at the start: the bullet's text joins the previous shown bullet; its children stay in place. */
export function mergeIntoPrevious(blocks: NoteBlock[], index: number, previous: number): { blocks: NoteBlock[]; caret: number } {
  const caret = blocks[previous].text.length;
  const next = blocks.slice();
  next[previous] = { ...next[previous], text: next[previous].text + next[index].text };
  next.splice(index, 1);
  return { blocks: normalize(next), caret };
}

// --- text: concept links and inline formatting -------------------------------------------------------------------

const STORED_LINK = /\[\[c:(\d+)\]\]/g;
const TYPED_LINK = /\[\[([^[\]\n]+?)\]\]/g;

/** Stored → edited: [[c:12]] reads as [[Priority queue]]. A link to a missing concept is left as stored. */
export function toEditable(text: string, byId: ReadonlyMap<number, Concept>): string {
  return text.replace(STORED_LINK, (match, id: string) => {
    const concept = byId.get(Number(id));
    return concept ? `[[${concept.name}]]` : match;
  });
}

/** Edited → stored: [[Priority queue]] is saved by id when a concept has that name, so links follow renames. */
export function toStored(text: string, byName: ReadonlyMap<string, Concept>): string {
  return text.replace(TYPED_LINK, (match, name: string) => {
    if (/^c:\d+$/.test(name)) return match;
    const concept = byName.get(name.trim().toLowerCase());
    return concept ? `[[c:${concept.id}]]` : match;
  });
}

export type Segment =
  | { kind: 'text' | 'bold' | 'italic'; text: string }
  | { kind: 'concept'; id: number; name: string }
  | { kind: 'unlinked'; text: string };

const INLINE = /\[\[c:(\d+)\]\]|\[\[([^[\]\n]+?)\]\]|\*\*([^*\n]+?)\*\*|\*([^*\n]+?)\*/g;

/** Splits stored text into what the outline displays: plain text, **bold**, *italic* and concept links. */
export function segments(text: string, byId: ReadonlyMap<number, Concept>): Segment[] {
  const result: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) result.push({ kind: 'text', text: text.slice(last, match.index) });
    const [, id, typed, bold, italic] = match;
    if (id !== undefined) {
      const concept = byId.get(Number(id));
      result.push(concept ? { kind: 'concept', id: concept.id, name: concept.name } : { kind: 'unlinked', text: 'Missing concept' });
    } else if (typed !== undefined) result.push({ kind: 'unlinked', text: typed });
    else if (bold !== undefined) result.push({ kind: 'bold', text: bold });
    else result.push({ kind: 'italic', text: italic });
    last = match.index + match[0].length;
  }
  if (last < text.length) result.push({ kind: 'text', text: text.slice(last) });
  return result;
}

/** The [[ query being typed right before the caret, if any. */
export function linkQuery(text: string, caret: number): { start: number; query: string } | null {
  const match = /\[\[([^[\]\n]*)$/.exec(text.slice(0, caret));
  return match ? { start: match.index, query: match[1] } : null;
}

/** Concepts for the [[ picker: names starting with the query first, then names containing it. */
export function matchConcepts(concepts: Concept[], query: string, limit = 8): Concept[] {
  const term = query.trim().toLowerCase();
  const starts = concepts.filter((concept) => concept.name.toLowerCase().startsWith(term));
  const contains = concepts.filter((concept) => !concept.name.toLowerCase().startsWith(term) && concept.name.toLowerCase().includes(term));
  return [...starts, ...contains].slice(0, limit);
}
