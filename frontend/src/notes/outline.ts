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

/**
 * Indices of the bullets that are shown: descendants of a collapsed bullet are hidden. Bullets in openForViewing
 * show their children anyway without being changed, e.g. to reveal a bullet someone navigated to.
 */
export function visibleIndices(blocks: NoteBlock[], openForViewing: ReadonlySet<string> = new Set()): number[] {
  const shown: number[] = [];
  let hiddenBelow = Infinity;
  blocks.forEach((block, index) => {
    if (block.depth > hiddenBelow) return;
    hiddenBelow = Infinity;
    shown.push(index);
    if (block.collapsed && !openForViewing.has(block.id) && hasChildren(blocks, index)) hiddenBelow = block.depth;
  });
  return shown;
}

/** The collapsed bullets above the given one, which must be open for it to show. */
export function collapsedAncestors(blocks: NoteBlock[], blockId: string): string[] {
  const index = blocks.findIndex((block) => block.id === blockId);
  const ids: string[] = [];
  if (index < 0) return ids;
  let depth = blocks[index].depth;
  for (let position = index - 1; position >= 0 && depth > 0; position -= 1) {
    if (blocks[position].depth < depth) {
      depth = blocks[position].depth;
      if (blocks[position].collapsed) ids.push(blocks[position].id);
    }
  }
  return ids;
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
  // Bullets no longer fold, so a line with lines under it always continues into them.
  const openChildren = hasChildren(blocks, index);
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

// An attribute: "question:: …" as stored, "/question: …" as written. A space (or a link) after the colons tells it from
// "std::vector". The older "/uses [[…]]", without the colon, still reads as one (but "/io [[…]]" is a flowchart step).
const STORED_ATTRIBUTE = /^(\s*)(\p{L}[\p{L}\p{N}_ '’?-]{0,59}?)\s*::(?=\s|\[\[)/u;
const TYPED_ATTRIBUTE = /^(\s*)\/(\p{L}[\p{L}\p{N}_ '’?-]{0,59}?):(?=\s|\[\[)/u;
const TYPED_RELATION = /^(\s*)\/(?!(?:start|end|process|decision|io|data|external|sub|stop) )(\p{L}[\p{L}\p{N}_ '’?-]{0,59}?) (?=\[\[)/u;
const STORED_FLOWCHART = /^(\s*)flowchart::\s?/i;
const TYPED_FLOWCHART = /^(\s*)\/flowchart(?: |$)/i;

/** A line that starts a flowchart: "flowchart:: Name" as stored ("/flowchart Name" as written). Its name, or null. */
export function flowchartLine(text: string): string | null {
  return STORED_FLOWCHART.test(text) ? text.replace(STORED_FLOWCHART, '').trim() : null;
}

/** The line a flowchart step is written on, from its key ("line#2" is the third step chained on it). */
export const stepLine = (key: string) => key.split('#', 1)[0];

/** The index of the flowchart line a line is written under (its steps, arrows, details), or null. */
export function flowchartOwner(blocks: readonly NoteBlock[], index: number): number | null {
  let depth = blocks[index]?.depth ?? 0;
  for (let at = index - 1; at >= 0 && depth > 0; at -= 1) {
    if (blocks[at].depth < depth) {
      if (flowchartLine(blocks[at].text) !== null) return at;
      depth = blocks[at].depth;
    }
  }
  return null;
}

/** Where a flowchart's block ends: the index after its last line. */
export function flowchartEnd(blocks: readonly NoteBlock[], index: number): number {
  let end = index + 1;
  while (end < blocks.length && blocks[end].depth > blocks[index].depth) end += 1;
  return end;
}

/** Stored → edited links: [[c:12]] reads as [[Priority queue]] (a link to a missing concept is left as stored). */
export function linksEditable(text: string, byId: ReadonlyMap<number, Concept>): string {
  return text.replace(STORED_LINK, (match, id: string) => {
    const concept = byId.get(Number(id));
    return concept ? `[[${concept.name}]]` : match;
  });
}
/** Edited → stored links: [[Priority queue]] is saved by id when a concept has that name, so links follow renames. */
export function linksStored(text: string, byName: ReadonlyMap<string, Concept>): string {
  return text.replace(TYPED_LINK, (match, name: string) => {
    if (/^[cnf]:\d+$/.test(name)) return match;
    const concept = byName.get(name.trim().toLowerCase());
    return concept ? `[[c:${concept.id}]]` : match;
  });
}

/** Stored → edited: links by name, "question:: …" as "/question: …", and "flowchart:: Name" as "/flowchart Name". */
export function toEditable(text: string, byId: ReadonlyMap<number, Concept>): string {
  const linked = linksEditable(text, byId);
  if (STORED_FLOWCHART.test(linked)) return linked.replace(STORED_FLOWCHART, (_match, space: string) => `${space}/flowchart `);
  return linked.replace(STORED_ATTRIBUTE, (_match, space: string, name: string) => `${space}/${name}:`);
}

/** Edited → stored, the other way round. */
export function toStored(text: string, byName: ReadonlyMap<string, Concept>): string {
  const linked = linksStored(text, byName);
  if (TYPED_FLOWCHART.test(linked)) return linked.replace(TYPED_FLOWCHART, (_match, space: string) => `${space}flowchart:: `);
  return linked
    .replace(TYPED_ATTRIBUTE, (_match, space: string, name: string) => `${space}${name}::`)
    .replace(TYPED_RELATION, (_match, space: string, name: string) => `${space}${name}:: `);
}

/** Where the name of an attribute being written ends ("/question:" in "/question: Why?"), or 0. */
export const attributeEnd = (editable: string) => TYPED_ATTRIBUTE.exec(editable)?.[0].length ?? 0;

export type Segment =
  | { kind: 'text'; text: string }
  | { kind: 'concept'; id: number; name: string }
  | { kind: 'unlinked'; text: string }
  | { kind: 'math'; tex: string; display: boolean }
  | { kind: 'item'; item: 'note' | 'flowchart'; id: number; name: string };

/** Names for [[n:id]] note links and [[f:id]] flowchart links (left behind when something is promoted). */
export type ItemNames = { notes: ReadonlyMap<number, string>; flowcharts: ReadonlyMap<number, string> };
const NO_ITEMS: ItemNames = { notes: new Map(), flowcharts: new Map() };

/**
 * Display math $$…$$, inline math $…$ and links, tried in that order. An inline formula can't start or end with a
 * space or be followed by a digit, so prices like "$5 and $10" stay text; \$ is always a literal dollar sign.
 */
const INLINE = /(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$|(?<![\\$])\$(?=[^\s$])([^$\n]*?[^\s\\$])\$(?![\d$])|\[\[c:(\d+)\]\]|\[\[([nf]):(\d+)\]\]|\[\[([^[\]\n]+?)\]\]/g;

const plain = (text: string) => text.replace(/\\\$/g, '$');

/** Splits stored text into what the outline displays: plain text, math and links. */
export function segments(text: string, byId: ReadonlyMap<number, Concept>, items: ItemNames = NO_ITEMS): Segment[] {
  const result: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) result.push({ kind: 'text', text: plain(text.slice(last, match.index)) });
    const [, display, inline, id, itemKind, itemId, typed] = match;
    if (display !== undefined) result.push({ kind: 'math', tex: display.trim(), display: true });
    else if (inline !== undefined) result.push({ kind: 'math', tex: inline, display: false });
    else if (id !== undefined) {
      const concept = byId.get(Number(id));
      result.push(concept ? { kind: 'concept', id: concept.id, name: concept.name } : { kind: 'unlinked', text: 'Missing concept' });
    } else if (itemKind !== undefined) {
      const item = itemKind === 'n' ? 'note' : 'flowchart';
      const name = (item === 'note' ? items.notes : items.flowcharts).get(Number(itemId));
      result.push({ kind: 'item', item, id: Number(itemId), name: name ?? (item === 'note' ? 'Note' : 'Flowchart') });
    } else if (typed !== undefined) result.push({ kind: 'unlinked', text: typed });
    last = match.index + match[0].length;
  }
  if (last < text.length) result.push({ kind: 'text', text: plain(text.slice(last)) });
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

/** One suggestion of the [[ completion: an existing concept, or creating a new one with the typed name. */
export type LinkOption = { kind: 'concept'; concept: Concept } | { kind: 'create'; name: string };

/**
 * What the [[ completion offers for the typed name: names starting with it, names containing it, close spellings,
 * then (when allowed) a new concept. Nothing until something is typed.
 */
export function linkOptions(concepts: Concept[], query: string, canCreate: boolean): LinkOption[] {
  const name = query.trim();
  if (!name) return [];
  const matches = matchConcepts(concepts, query);
  const close = similarConcepts(concepts, name).filter((concept) => !matches.includes(concept));
  // A near spelling ("priority queues" for "Priority queue") is likelier meant than a new concept; a name that only
  // contains a shorter one ("Johnson's Algorithm" around "Algorithm") is likelier new, so it comes after creating.
  const wanted = comparable(name).length;
  const near = close.filter((concept) => Math.abs(comparable(concept.name).length - wanted) <= 2);
  const loose = close.filter((concept) => !near.includes(concept));
  const option = (concept: Concept): LinkOption => ({ kind: 'concept', concept });
  const creating: LinkOption[] = canCreate && !concepts.some((concept) => concept.name.toLowerCase() === name.toLowerCase()) ? [{ kind: 'create', name }] : [];
  return [...matches.map(option), ...near.map(option), ...creating, ...loose.map(option)];
}

/**
 * The faded text after the caret, as in a code editor: the rest of the name when what was typed starts it, plus
 * the closing ]]. Null when the match is elsewhere in the name; it is then named beside the line instead.
 */
export function completionSuffix(option: LinkOption, query: string): string | null {
  if (option.kind === 'create') return ']]';
  const { name } = option.concept;
  return name.toLowerCase().startsWith(query.toLowerCase()) ? `${name.slice(query.length)}]]` : null;
}

// --- concept pages: attributes, and creating concepts by citing them ----------------------------------------------

const ATTRIBUTE_LINE = /^\s*(\p{L}[\p{L}\p{N}_ '’?-]{0,59}?)\s*::(?=\s|\[\[|$)\s*/u;

/**
 * A line like "question:: When does it fail?" is an attribute: a name its writer chose, and what they put in it. One
 * that links concepts ("uses:: [[c:12]] — why") is a relationship too (see backend concept_service). Null for any
 * other line.
 */
export function attributeLine(text: string): { label: string; rest: string } | null {
  const match = ATTRIBUTE_LINE.exec(text);
  if (!match || /^flowchart$/i.test(match[1])) return null;
  return { label: match[1].replace(/_+/g, ' '), rest: text.slice(match[0].length) };
}

/** A stored relationship bullet's parts: "contrasts with:: [[c:16]]" gives its type and the first linked concept. */
export function relationParts(text: string): { type: string; targetId: number } | null {
  const match = ATTRIBUTE_LINE.exec(text);
  const target = match ? /\[\[c:(\d+)\]\]/.exec(text.slice(match[0].length)) : null;
  return match && target ? { type: match[1].trim(), targetId: Number(target[1]) } : null;
}

const comparable = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/(es|s)$/, '');

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length];
}

/** Existing concepts a new name probably means: same words ignoring case, punctuation and plurals, or a near spelling. */
export function similarConcepts(concepts: Concept[], name: string, limit = 3): Concept[] {
  const wanted = comparable(name);
  if (!wanted) return [];
  const scored = concepts.map((concept) => {
    const other = comparable(concept.name);
    if (other === wanted) return { concept, score: 0 };
    if (Math.min(other.length, wanted.length) >= 4 && (other.includes(wanted) || wanted.includes(other))) return { concept, score: 1 };
    if (Math.min(other.length, wanted.length) >= 4 && editDistance(other, wanted) <= 2) return { concept, score: 2 };
    return null;
  }).filter((item): item is { concept: Concept; score: number } => item !== null);
  return scored.sort((a, b) => a.score - b.score || a.concept.name.localeCompare(b.concept.name)).slice(0, limit).map((item) => item.concept);
}

// --- the journal: lines that get sent into the file system (see sendLine.ts) ---------------------------------

export type SendKind = 'concept' | 'note' | 'concept_addition' | 'flowchart';


/** Concepts cited in the top-level branch (a top line and everything under it) holding the line at index. */
export function nearbyConcepts(blocks: NoteBlock[], index: number): number[] {
  let start = index;
  while (start > 0 && blocks[start].depth > 0) start -= 1;
  let end = start + 1;
  while (end < blocks.length && blocks[end].depth > 0) end += 1;
  const ids = new Set<number>();
  for (const block of blocks.slice(start, end)) for (const match of block.text.matchAll(/\[\[c:(\d+)\]\]/g)) ids.add(Number(match[1]));
  return [...ids];
}

/** A line with its style set, or removed for a plain bullet. */
export function withStyle(block: NoteBlock, style: NoteBlock['style']): NoteBlock {
  const { style: _old, ...rest } = block;
  return style ? { ...rest, style } : rest;
}

/**
 * The one shortcut at the start of a journal line: "- " makes a text line a bullet. Returns the line's new style and
 * how many characters the marker took, or null.
 */
export function lineShortcut(block: NoteBlock, editable: string): { style: NoteBlock['style']; length: number } | null {
  if (block.style === undefined) return null;
  if (editable.startsWith('- ')) return { style: undefined, length: 2 };
  return null;
}

/** A line written before headings were dropped reads as plain text. */
export const isBullet = (block: NoteBlock) => block.style === undefined;

/** The bullet and everything under it. */
export function branch(blocks: NoteBlock[], index: number): NoteBlock[] {
  return blocks.slice(index, subtreeEnd(blocks, index));
}

/** A bullet's text as a plain name: links by name, formatting removed. */
export function plainName(text: string, byId: ReadonlyMap<number, Concept>): string {
  return text
    .replace(/\[\[c:(\d+)\]\]/g, (_match, id: string) => byId.get(Number(id))?.name ?? '')
    .replace(/\[\[[nf]:\d+\]\]/g, '')
    .replace(/\[\[([^[\]\n]+?)\]\]/g, '$1')
    .replace(/\*\*(.+?)\*\*|\*(.+?)\*/g, (_match, bold?: string, italic?: string) => bold ?? italic ?? '')
    .replace(/→/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}


/**
 * A flowchart line split for colouring, the way a code editor colours syntax: the branch label of a question's branch
 * ("yes ->", "FAIL (failure) ->", or the older "yes:"), each arrow, and "back to …" with the step it points at.
 * branch: the line is a branch of a question (its parent line ends in "?"), so a leading "label ->" is a label.
 */
export type FlowToken =
  | { kind: 'text'; text: string }
  | { kind: 'arrow'; text: string }
  | { kind: 'label'; text: string; tone: 'yes' | 'no' | 'retry' | 'other' }
  | { kind: 'back'; text: string; target: string };

const FLOW_ARROW = /(\s*(?:->|→)\s*)/;
const BRANCH_LABEL = /^([^:[\]→>]{1,40}?)(\s*(?:->|→)\s*|:\s+)/;
const ARROW_KIND = /\((yes|no|success|failure|retry|normal)\)\s*$/i;

function tone(label: string): 'yes' | 'no' | 'retry' | 'other' {
  const word = (ARROW_KIND.exec(label)?.[1] ?? label).trim().toLowerCase();
  return word === 'yes' || word === 'success' ? 'yes' : word === 'no' || word === 'failure' ? 'no' : word === 'retry' ? 'retry' : 'other';
}

export function flowTokens(text: string, branch: boolean): FlowToken[] {
  const tokens: FlowToken[] = [];
  let rest = text;
  const label = branch ? BRANCH_LABEL.exec(rest) : null;
  if (label) {
    tokens.push({ kind: 'label', text: label[1], tone: tone(label[1]) });
    tokens.push(/:\s+$/.test(label[2]) ? { kind: 'text', text: label[2] } : { kind: 'arrow', text: label[2] });
    rest = rest.slice(label[0].length);
  }
  for (const part of rest.split(FLOW_ARROW)) {
    if (!part) continue;
    if (FLOW_ARROW.test(part) && /^\s*(?:->|→)\s*$/.test(part)) { tokens.push({ kind: 'arrow', text: part }); continue; }
    const back = /^(\s*)(back\s+to)(\s+)(.+)$/i.exec(part);
    if (back) {
      if (back[1]) tokens.push({ kind: 'text', text: back[1] });
      tokens.push({ kind: 'back', text: `${back[2]}${back[3]}`, target: back[4] });
    } else tokens.push({ kind: 'text', text: part });
  }
  return tokens;
}

type FlowLine = { text: string; depth: number };

/** Whether a flowchart line is a branch ("yes -> …"): the line it is under asks a question. */
export function isFlowBranch(lines: readonly FlowLine[], index: number): boolean {
  let at = index - 1;
  while (at >= 0 && lines[at].depth >= lines[index].depth) at -= 1;
  const parent = at < 0 ? '' : lines[at].text.trim();
  return parent.endsWith('?') || /^\/decision\b/i.test(parent);
}

/** The names of the steps written in a flowchart's lines (for checking that each "back to …" finds one). */
export function flowStepNames(lines: readonly FlowLine[]): string[] {
  const names: string[] = [];
  for (const [index, { text }] of lines.entries()) {
    for (const token of flowTokens(text, isFlowBranch(lines, index))) {
      if (token.kind === 'text' && token.text.trim() && !/^\s*:\s*$/.test(token.text)) {
        names.push(token.text.replace(/^\/(start|end|process|decision|io|data|external|sub)\s+/i, '').replace(/\[\[|\]\]/g, '').replace(/\s+—\s+.*$/, '').trim().toLowerCase());
      }
    }
  }
  return names.filter(Boolean);
}

/** Whether "back to <words>" finds a step: one with that name, or whose name starts with or contains the words. */
export function findsStep(words: string, names: string[]): boolean {
  const wanted = words.replace(/\[\[|\]\]/g, '').trim().toLowerCase();
  if (names.includes(wanted)) return true;
  return wanted.length >= 3 && names.some((name) => name.startsWith(wanted) || name.includes(wanted));
}
