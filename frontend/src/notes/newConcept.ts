/**
 * Writing up a new concept in place, one labelled line per attribute. Only its name is needed; what else it records is
 * up to whoever writes it: the attributes they chose for every new concept (Settings › Attributes), any others they
 * add here by name, and plain notes.
 *
 * Under a ◇ line (/new) the labels are a way of editing the lines indented under it, which are saved with the note:
 * "question:: When does it fail?". Everything else under it is its notes, and "Name concept{Graphs}" holds the folder.
 * A concept cited as [[a new name]] has no lines yet, so its attributes become its page directly.
 */
import type { Concept, NoteBlock } from '../types';
import { attributeLine, emptyBlock, hasChildren, linksEditable, linksStored, normalize, subtreeEnd, withStyle } from './outline';
import { newLineParts } from './sendLine';

export type NewConcept = {
  name: string;
  /** Its page as written up. */
  blocks: NoteBlock[];
  /** The folder it goes in, by name or path; without one it is filed by what it connects to. */
  folder_name?: string;
  /** Concepts cited near it in the note, which help decide the folder it is filed in. */
  near?: number[];
};

/** One attribute of a new concept. added: it was added here, rather than being one that every new concept starts with. */
export type Attribute = { key: string; label: string; value: string; added: boolean };

type ById = ReadonlyMap<number, Concept>;
type ByName = ReadonlyMap<string, Concept>;

const line = (text: string, depth: number): NoteBlock => withStyle({ ...emptyBlock(depth), text }, 'text');
export const attributeKey = (label: string) => label.toLowerCase();
const written = (label: string, value: string, byName: ByName) => `${label}:: ${linksStored(value, byName)}`;

// --- the ◇ line itself: "Name concept{Folder}" --------------------------------------------------------------------

/** The name as it is being typed (spaces kept), without the folder. */
export function nameText(text: string): string {
  const { open } = newLineParts(text);
  return open < 0 ? text : text.slice(0, open).replace(/ $/, '');
}
export function withFolder(name: string, folder: string | null): string {
  const clean = (folder ?? '').replace(/[{}]/g, '').trimStart();
  return clean.trim() ? `${name} concept{${clean}}` : name;
}

// --- the lines under a ◇ line ---------------------------------------------------------------------------------------

/** Its attributes with the line each is on (at, or -1 while nothing is written), and the lines that are its notes. */
export type Slots = { attributes: (Attribute & { at: number })[]; rest: number[]; end: number };

/** editing: the line being written as ordinary text, which is left alone until you're done with it. */
export function conceptSlots(blocks: NoteBlock[], index: number, byId: ById, starting: readonly string[], editing?: string | null): Slots {
  const end = subtreeEnd(blocks, index);
  const depth = blocks[index].depth + 1;
  const attributes: Slots['attributes'] = starting.map((label) => ({ key: attributeKey(label), label, value: '', added: false, at: -1 }));
  const rest: number[] = [];
  for (let at = index + 1; at < end; at += 1) {
    const block = blocks[at];
    const found = block.depth === depth && block.id !== editing && !block.kind && !hasChildren(blocks, at) ? attributeLine(block.text) : null;
    const known = found && attributes.find((item) => item.key === attributeKey(found.label));
    if (!found || (known && known.at >= 0)) rest.push(at); // a second line with the same name stays an ordinary line
    else if (known) Object.assign(known, { at, value: linksEditable(found.rest, byId) });
    else attributes.push({ key: attributeKey(found.label), label: found.label, value: linksEditable(found.rest, byId), added: true, at });
  }
  return { attributes, rest, end };
}

/** Where a line for the attribute at this place in the list belongs: after the ones before it. */
const placeFor = (slots: Slots, index: number, order: number) => Math.max(index, ...slots.attributes.slice(0, order).map((item) => item.at)) + 1;

/** Puts what was typed for an attribute into its line. A starting one left blank has no line; an added one keeps it. */
export function writeAttribute(blocks: NoteBlock[], index: number, slots: Slots, key: string, value: string, byName: ByName): NoteBlock[] {
  const order = slots.attributes.findIndex((item) => item.key === key);
  const item = slots.attributes[order];
  if (!item) return blocks;
  const next = blocks.slice();
  if (item.at >= 0) {
    if (!value && !item.added) next.splice(item.at, 1);
    else next[item.at] = { ...next[item.at], text: written(item.label, value, byName) };
  } else if (value) next.splice(placeFor(slots, index, order), 0, line(written(item.label, value, byName), blocks[index].depth + 1));
  return next;
}

/** One more attribute, blank, after the others. */
export function addAttribute(blocks: NoteBlock[], index: number, slots: Slots, label: string): NoteBlock[] {
  if (slots.attributes.some((item) => item.key === attributeKey(label))) return blocks;
  const next = blocks.slice();
  next.splice(placeFor(slots, index, slots.attributes.length), 0, line(`${label}:: `, blocks[index].depth + 1));
  return next;
}

export function removeAttribute(blocks: NoteBlock[], slots: Slots, key: string): NoteBlock[] {
  const at = slots.attributes.find((item) => item.key === key)?.at ?? -1;
  return at < 0 ? blocks : blocks.filter((_, position) => position !== at);
}

export function setFolder(blocks: NoteBlock[], index: number, folder: string): NoteBlock[] {
  const next = blocks.slice();
  next[index] = { ...next[index], text: withFolder(nameText(next[index].text), folder) };
  return next;
}

/** A new empty line at the end of the notes. */
export function addNote(blocks: NoteBlock[], index: number, slots: Slots): { blocks: NoteBlock[]; id: string } {
  const made = line('', blocks[index].depth + 1);
  return { blocks: [...blocks.slice(0, slots.end), made, ...blocks.slice(slots.end)], id: made.id };
}

/** Without the attributes left blank: ready to be created, or to go back to being ordinary lines. */
export function withoutBlanks(blocks: NoteBlock[], slots: Slots): NoteBlock[] {
  const blank = new Set(slots.attributes.filter((item) => item.at >= 0 && !item.value.trim()).map((item) => item.at));
  return blank.size ? blocks.filter((_, at) => !blank.has(at)) : blocks;
}

/** The page of a concept that has no lines yet, from its attributes and notes. */
export function pageFrom(attributes: readonly Attribute[], notes: string, byName: ByName): NoteBlock[] {
  return normalize([
    ...attributes.filter((item) => item.value.trim()).map((item) => written(item.label, item.value.trim(), byName)),
    ...notes.split('\n').map((text) => linksStored(text.trim(), byName)).filter(Boolean),
  ].map((text) => line(text, 0)));
}
