import { ChevronDown, ChevronRight } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';

import { api } from '../api/client';
import type { Concept, KnowledgeEntry, NoteBlock, PromoteRequest, PromoteSuggestion } from '../types';
import { historyStore } from '../workspace/history';
import { ConceptDraft, type DraftDetails, type NewConcept } from './ConceptDraft';
import { LinkGhost } from './LinkGhost';
import { MathText } from './MathText';
import { SendPopover } from './SendPopover';
import {
  collapsedAncestors,
  emptyBlock,
  hasChildren,
  indent,
  insertBefore,
  linkOptions,
  linkQuery,
  type LinkOption,
  mergeIntoPrevious,
  move,
  normalize,
  outdent,
  plainName,
  guessSendKind,
  relationParts,
  relationPrefix,
  SEND_MARKER,
  subtreeEnd,
  type ItemNames,
  segments,
  split,
  toEditable,
  toggleCollapsed,
  toStored,
  typeFromSummary,
  visibleIndices,
} from './outline';

const SAVE_DELAY_MS = 600;

/** Anything edited as an outline: a note, or a concept's own page. */
export type OutlineDocument = { id: number; name: string; blocks: NoteBlock[] };

type Props = {
  note: OutlineDocument;
  concepts: Concept[];
  /** Saves the outline; group folds the save into an earlier Undo step. Defaults to saving a note. */
  save?: (blocks: NoteBlock[], group?: number) => Promise<unknown>;
  /** Creates a concept cited as [[name]]. Without it, unknown names simply stay unlinked text. */
  createConcept?: (concept: NewConcept) => Promise<Concept>;
  titleLabel?: string;
  /** Shown above the title (e.g. a concept's type) and below the outline (e.g. its backlinks). */
  header?: ReactNode;
  children?: ReactNode;
  /** Put the cursor in the title, e.g. right after "New note". */
  focusTitle?: boolean;
  onRename: (name: string) => Promise<void>;
  onOpenConcept: (conceptId: number) => void;
  onError: (message: string | null) => void;
  /** Reveal and briefly highlight one bullet, e.g. when arriving from a concept's backlinks. */
  highlight?: { blockId: string; requestId: number };
  /** Sends a special bullet's branch into the file system (journal notes). Without it there are no special bullets. */
  onPromote?: (blockId: string, request: Omit<PromoteRequest, 'block_id'>) => Promise<void>;
  /** Folders for the Send popup's destination picker, and its suggested folder for a bullet. */
  entries?: KnowledgeEntry[];
  suggest?: (blockId: string) => Promise<PromoteSuggestion>;
  /** Names for note and flowchart links, and what opening one does. */
  items?: ItemNames;
  onOpenItem?: (item: 'note' | 'flowchart', id: number) => void;
};

type Picker = { blockId: string; start: number; query: string; caret: number; active: number };
/** A cited [[name]] becoming a concept: its faded detail bullets sit under the citing bullet until done. `typed`
 * when it was just typed there, so editing goes back to it afterwards (rather than from a click on an unlinked name). */
type Draft = { blockId: string; name: string; typed: boolean };

/** A note with only its starting empty bullet is saved as an empty outline. */
const payloadOf = (blocks: NoteBlock[]) => (blocks.length === 1 && !blocks[0].text && !blocks[0].depth ? [] : blocks);

/**
 * Outline editor. Each bullet shows formatted text (bold, italic, concept chips); the bullet being edited becomes a
 * plain textarea with the raw text, so formatting and [[links]] stay simple to type. Changes save on their own a
 * moment after typing stops, and every save until focus leaves the note joins one Undo step.
 */
export function NoteEditor({ note, concepts, save: saveBlocks, createConcept, titleLabel = 'Note title', header, children, focusTitle, onRename, onOpenConcept, onError, highlight, onPromote, entries = [], suggest, items, onOpenItem }: Props) {
  const [blocks, setBlocks] = useState<NoteBlock[]>(() => (note.blocks.length ? note.blocks : [emptyBlock()]));
  const [title, setTitle] = useState(note.name);
  const [editing, setEditing] = useState<string | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  /** The special bullet whose Send popup is open, and those put off with "Later" while this note is open. */
  const [sending, setSending] = useState<string | null>(null);
  const later = useRef(new Set<string>());
  const previousEditing = useRef<string | null>(null);
  const pendingSend = useRef<string | null>(null);
  /** While a new concept's faded bullets are open, a special bullet around it waits to ask. */
  const drafting = useRef(false);
  drafting.current = draft !== null;
  const inflight = useRef<Promise<unknown>>(Promise.resolve());
  const [flash, setFlash] = useState<string | null>(null);
  /** Folded bullets shown open for viewing only; never saved. */
  const [openForViewing, setOpenForViewing] = useState<ReadonlySet<string>>(() => new Set());
  const root = useRef<HTMLDivElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const focusRequest = useRef<{ id: string; caret: number | 'end' } | null>(null);
  const latest = useRef(blocks);
  latest.current = blocks;
  const saved = useRef(JSON.stringify(note.blocks));
  const timer = useRef<number | undefined>(undefined);
  const group = useRef<number | undefined>(undefined);
  const session = useRef(0);
  const callbacks = useRef({ onError, saveBlocks });
  callbacks.current = { onError, saveBlocks };

  const byId = useMemo(() => new Map(concepts.map((concept) => [concept.id, concept])), [concepts]);
  const byName = useMemo(() => new Map(concepts.map((concept) => [concept.name.toLowerCase(), concept])), [concepts]);
  const shown = useMemo(() => visibleIndices(blocks, openForViewing), [blocks, openForViewing]);

  function save() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const payload = payloadOf(latest.current);
    const serialized = JSON.stringify(payload);
    if (serialized === saved.current) return;
    saved.current = serialized;
    const started = session.current;
    const write = callbacks.current.saveBlocks ?? ((next: NoteBlock[], joined?: number) => api.updateNote(note.id, { blocks: next }, joined));
    inflight.current = write(payload, group.current)
      .then(() => {
        if (session.current === started) group.current ??= historyStore.getSnapshot().undo.at(-1)?.id;
        callbacks.current.onError(null);
      })
      .catch((err) => {
        saved.current = '';
        callbacks.current.onError(err instanceof Error ? err.message : 'Could not save the note');
      });
  }
  const saveRef = useRef(save);
  saveRef.current = save;

  /** Saves anything pending and waits for every save to land, so the server sees the outline as shown. */
  async function flush() {
    save();
    await inflight.current;
  }

  // A special bullet asks where it goes once you've written its branch: when editing moves out of it.
  useEffect(() => {
    const previous = previousEditing.current;
    previousEditing.current = editing;
    if (drafting.current) return;
    if (!onPromote || editing === previous) return;
    const list = latest.current;
    const now = editing === null ? -1 : list.findIndex((block) => block.id === editing);
    const outside = (index: number) => now < index || now >= subtreeEnd(list, index);
    // Enter on a branch's last bullet makes an empty bullet just after it, usually about to be indented into it:
    // that waits for the next move instead of asking straight away.
    const waiting = pendingSend.current;
    pendingSend.current = null;
    if (waiting !== null) {
      const index = list.findIndex((block) => block.id === waiting);
      if (index >= 0 && list[index].kind === 'send' && !later.current.has(waiting) && outside(index)) {
        if (now === subtreeEnd(list, index) && !list[now].text) pendingSend.current = waiting;
        else setSending(waiting);
        return;
      }
    }
    if (previous === null) return;
    const from = list.findIndex((block) => block.id === previous);
    if (from < 0) return;
    for (let index = from; index >= 0; index -= 1) {
      if (list[index].depth > list[from].depth) continue;
      const end = subtreeEnd(list, index);
      if (from >= end) continue;
      if (list[index].kind === 'send' && !later.current.has(list[index].id)) {
        if (!outside(index)) return;
        if (now === end && !list[now].text) pendingSend.current = list[index].id;
        else setSending(list[index].id);
        return;
      }
      if (list[index].depth === 0) return;
    }
  }, [editing, onPromote]);

  function setKind(blockId: string, kind: 'send' | undefined) {
    update(latest.current.map((block) => {
      if (block.id !== blockId) return block;
      const { kind: _old, ...rest } = block;
      return kind ? { ...rest, kind } : rest;
    }));
  }

  useEffect(() => () => saveRef.current(), []);
  useEffect(() => {
    if (!focusTitle) return;
    titleInput.current?.focus();
    titleInput.current?.select();
  }, [focusTitle]);

  // Arriving at a bullet: open the branches hiding it for viewing only (the saved outline keeps them folded).
  useEffect(() => {
    if (!highlight) return undefined;
    const hiding = collapsedAncestors(latest.current, highlight.blockId);
    if (hiding.length) setOpenForViewing((current) => new Set([...current, ...hiding]));
    setFlash(highlight.blockId);
    const timeout = window.setTimeout(() => setFlash(null), 1800);
    return () => window.clearTimeout(timeout);
  }, [highlight?.blockId, highlight?.requestId]);

  useEffect(() => {
    if (flash) root.current?.querySelector<HTMLElement>(`[data-block-row="${flash}"]`)?.scrollIntoView?.({ block: 'center' });
  }, [flash]);

  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    const element = root.current?.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${request.id}"]`);
    if (!element) return;
    focusRequest.current = null;
    element.focus();
    const caret = request.caret === 'end' ? element.value.length : Math.min(request.caret, element.value.length);
    element.setSelectionRange(caret, caret);
  });

  useLayoutEffect(() => {
    const element = root.current?.querySelector<HTMLTextAreaElement>('textarea[data-block-id]');
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  });

  function update(next: NoteBlock[]) {
    setBlocks(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => saveRef.current(), SAVE_DELAY_MS);
  }

  function edit(id: string, caret: number | 'end' = 'end') {
    focusRequest.current = { id, caret };
    setEditing(id);
  }

  function leaveEditor(event: FocusEvent<HTMLDivElement>) {
    if (root.current?.contains(event.relatedTarget as Node | null)) return;
    save();
    session.current += 1;
    group.current = undefined;
  }

  async function commitTitle() {
    const name = title.trim();
    if (!name) { setTitle(note.name); return; }
    if (name === note.name) return;
    try { await onRename(name); onError(null); }
    catch (err) { setTitle(note.name); onError(err instanceof Error ? err.message : 'Could not rename the note'); }
  }

  function setText(index: number, editable: string, caret: number) {
    const block = blocks[index];
    const next = blocks.slice();
    // ">> " at the start of a bullet marks it as a special bullet to send into your files.
    if (onPromote && editable.startsWith(SEND_MARKER) && block.kind !== 'send') {
      next[index] = { ...block, kind: 'send', text: toStored(editable.slice(SEND_MARKER.length), byName) };
      update(next);
      focusRequest.current = { id: block.id, caret: Math.max(0, caret - SEND_MARKER.length) };
      return;
    }
    next[index] = { ...block, text: toStored(editable, byName) };
    update(next);
    const open = linkQuery(editable, caret);
    setPicker(open ? { blockId: block.id, start: open.start, query: open.query, caret, active: 0 } : null);
  }

  /** The [[ completion: matching concepts, close spellings, then a new concept when the name isn't one yet. */
  function pickerOptions(query: string): LinkOption[] {
    return linkOptions(concepts, query, Boolean(createConcept));
  }

  /** Accepts a suggestion: the typed [[name becomes the link; a new name also opens its faded detail bullets. */
  function choose(index: number, element: HTMLTextAreaElement, option: LinkOption) {
    if (!picker) return;
    const { value } = element;
    const caret = element.selectionStart;
    const name = option.kind === 'concept' ? option.concept.name : option.name;
    const inserted = `[[${name}]]`;
    const rest = value.slice(caret).replace(/^\]\]/, '');
    const next = blocks.slice();
    next[index] = { ...blocks[index], text: toStored(value.slice(0, picker.start) + inserted + rest, byName) };
    update(next);
    setPicker(null);
    if (option.kind === 'concept') {
      focusRequest.current = { id: blocks[index].id, caret: picker.start + inserted.length };
      return;
    }
    setDraftError(null);
    setDraft({ blockId: blocks[index].id, name, typed: true });
  }

  /** Replaces the cited [[name]] with a link to the concept and puts the given bullets under it. */
  function linkDraft(target: Draft, concept: Concept, children: string[] = []) {
    setDraft(null);
    const index = latest.current.findIndex((item) => item.id === target.blockId);
    if (index < 0) return;
    const current = latest.current[index];
    const text = current.text.replace(`[[${target.name}]]`, `[[c:${concept.id}]]`);
    const next = latest.current.slice();
    next[index] = { ...current, text };
    next.splice(index + 1, 0, ...children.map((child) => ({ ...emptyBlock(current.depth + 1), text: child })));
    update(next);
    if (!target.typed) return;
    const names = new Map(byId).set(concept.id, concept);
    const at = toEditable(text, names).indexOf(`[[${concept.name}]]`);
    edit(current.id, at < 0 ? 'end' : at + concept.name.length + 4);
  }

  /** The faded bullets are done: create the concept with what was written in them, which also stays in the note. */
  async function finishDraft(details: DraftDetails) {
    const target = draft;
    if (!target || !createConcept) return;
    const summary = details.summary ? toStored(details.summary, byName) : '';
    const relation = details.relation ? toStored(details.relation, byName) : '';
    const parts = relationParts(relation);
    setDraftBusy(true);
    try {
      const concept = await createConcept({
        name: target.name,
        concept_type: typeFromSummary(details.summary),
        description: summary,
        relation: parts ? { type: parts.type, target_id: parts.targetId } : null,
      });
      linkDraft(target, concept, [summary, relation].filter(Boolean));
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : 'Could not create the concept');
    } finally {
      setDraftBusy(false);
    }
  }

  /** No concept after all: the name stays as plain [[text]]. */
  function cancelDraft() {
    const target = draft;
    setDraft(null);
    if (!target?.typed) return;
    const block = latest.current.find((item) => item.id === target.blockId);
    if (!block) return;
    const at = toEditable(block.text, byId).indexOf(`[[${target.name}]]`);
    edit(block.id, at < 0 ? 'end' : at + target.name.length + 4);
  }

  function wrapSelection(index: number, element: HTMLTextAreaElement, marker: string) {
    const { value, selectionStart: start, selectionEnd: end } = element;
    const editable = value.slice(0, start) + marker + value.slice(start, end) + marker + value.slice(end);
    const next = blocks.slice();
    next[index] = { ...blocks[index], text: toStored(editable, byName) };
    update(next);
    focusRequest.current = { id: blocks[index].id, caret: end + marker.length * (start === end ? 1 : 2) };
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>, index: number) {
    const element = event.currentTarget;
    const { value, selectionStart: caret, selectionEnd } = element;
    const block = blocks[index];
    const position = shown.indexOf(index);
    const options = picker?.blockId === block.id ? pickerOptions(picker.query) : [];

    if (options.length && picker) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setPicker({ ...picker, active: (picker.active + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length });
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        choose(index, element, options[picker.active] ?? options[0]);
        return;
      }
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (picker) { setPicker(null); return; }
      setEditing(null);
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-block-view="${block.id}"]`)?.focus());
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key === 'b' || event.key === 'i')) {
      event.preventDefault();
      wrapSelection(index, element, event.key === 'b' ? '**' : '*');
      return;
    }
    if (event.altKey && event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      update(move(blocks, index, event.key === 'ArrowUp' ? -1 : 1));
      focusRequest.current = { id: block.id, caret };
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      update(event.shiftKey ? outdent(blocks, index) : indent(blocks, index));
      focusRequest.current = { id: block.id, caret };
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (caret === 0 && selectionEnd === 0 && value) {
        update(insertBefore(blocks, index));
        focusRequest.current = { id: block.id, caret: 0 };
        return;
      }
      // Split the stored text at the same point as the edited text, so a link before the caret stays intact.
      const storedCaret = toStored(value.slice(0, caret), byName).length;
      const result = split(blocks, index, storedCaret);
      update(result.blocks);
      edit(result.blocks[result.focus].id, 0);
      return;
    }
    if (event.key === 'Backspace' && caret === 0 && selectionEnd === 0) {
      const previous = position > 0 ? shown[position - 1] : null;
      if (previous === null) {
        if (!value && block.depth > 0) { event.preventDefault(); update(outdent(blocks, index)); focusRequest.current = { id: block.id, caret: 0 }; }
        return;
      }
      event.preventDefault();
      if (!value) {
        update(normalize(blocks.filter((_, at) => at !== index)));
        edit(blocks[previous].id, 'end');
        return;
      }
      const merged = mergeIntoPrevious(blocks, index, previous);
      update(merged.blocks);
      edit(blocks[previous].id, toEditable(blocks[previous].text, byId).length);
      return;
    }
    if (event.key === 'ArrowUp' && !event.shiftKey && !value.slice(0, caret).includes('\n') && position > 0) {
      event.preventDefault();
      edit(blocks[shown[position - 1]].id, 'end');
      return;
    }
    if (event.key === 'ArrowDown' && !event.shiftKey && !value.slice(caret).includes('\n') && position < shown.length - 1) {
      event.preventDefault();
      edit(blocks[shown[position + 1]].id, 0);
    }
  }

  return (
    <div ref={root} className="note-editor" data-testid="note-editor" onBlur={leaveEditor}>
      {header}
      <input
        ref={titleInput}
        className="note-title"
        aria-label={titleLabel}
        value={title}
        maxLength={140}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={() => void commitTitle()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); void commitTitle(); edit(blocks[shown[0]].id, 'end'); }
          if (event.key === 'Escape') { setTitle(note.name); event.currentTarget.blur(); }
        }}
      />
      <div className="note-outline" role="list" aria-label="Outline">
        {shown.map((index) => {
          const block = blocks[index];
          const parent = hasChildren(blocks, index);
          const viewingOpen = openForViewing.has(block.id);
          const folded = block.collapsed && !viewingOpen;
          const isEditing = editing === block.id;
          const options = isEditing && picker?.blockId === block.id ? pickerOptions(picker.query) : [];
          const relation = relationPrefix(block.text);
          return (
            <Fragment key={block.id}>
            <div className={`note-block${flash === block.id ? ' note-block-flash' : ''}`} role="listitem" aria-level={block.depth + 1} style={{ paddingLeft: block.depth * 22 }} data-testid="note-block" data-block-row={block.id}>
              {parent ? (
                <button
                  type="button"
                  className="note-toggle"
                  aria-label={folded ? 'Expand' : 'Collapse'}
                  aria-expanded={!folded}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    // A branch opened only for viewing folds back without changing the saved outline.
                    if (viewingOpen) setOpenForViewing((current) => new Set([...current].filter((id) => id !== block.id)));
                    else update(toggleCollapsed(blocks, index));
                  }}
                >
                  {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
              ) : <span className="note-toggle-space" />}
              {block.kind === 'send' ? (
                <button
                  type="button"
                  className="note-bullet-send"
                  aria-label="Send to your files"
                  title="Special bullet: send it to your files"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => { later.current.delete(block.id); setSending(block.id); }}
                >➜</button>
              ) : onPromote ? (
                <button
                  type="button"
                  className={`note-bullet note-bullet-button${parent && folded ? ' note-bullet-collapsed' : ''}`}
                  aria-label="Mark as a special bullet"
                  title="Mark as a special bullet to send to your files (or type >> )"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setKind(block.id, 'send')}
                />
              ) : <span className={`note-bullet${parent && folded ? ' note-bullet-collapsed' : ''}`} aria-hidden="true" />}
              {isEditing ? (
                <div className="note-input-wrap">
                  <textarea
                    className="note-input"
                    data-block-id={block.id}
                    aria-label="Bullet text"
                    rows={1}
                    value={toEditable(block.text, byId)}
                    onChange={(event) => setText(index, event.target.value, event.target.selectionStart)}
                    onKeyDown={(event) => keyDown(event, index)}
                    onBlur={() => { setPicker(null); setEditing((current) => (current === block.id ? null : current)); }}
                  />
                  {options.length > 0 && picker && (
                    <LinkGhost
                      value={toEditable(block.text, byId)}
                      caret={picker.caret}
                      query={picker.query}
                      options={options}
                      active={picker.active}
                      onAccept={() => {
                        const element = root.current?.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${block.id}"]`);
                        if (element) choose(index, element, options[picker.active] ?? options[0]);
                      }}
                    />
                  )}
                </div>
              ) : (
                <div
                  className="note-text"
                  tabIndex={0}
                  data-block-view={block.id}
                  aria-label={block.text ? undefined : 'Empty bullet'}
                  onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); edit(block.id); } }}
                  onMouseDown={(event) => { if (!(event.target as HTMLElement).closest('.note-concept')) { event.preventDefault(); edit(block.id); } }}
                >
                  {relation && <span className="note-relation">{relation.label}</span>}
                  {block.text ? segments(relation ? relation.rest : block.text, byId, items).map((segment, position) =>
                    segment.kind === 'concept' ? (
                      <button key={position} type="button" tabIndex={-1} className="note-concept" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onOpenConcept(segment.id); }}>{segment.name}</button>
                    ) : segment.kind === 'unlinked' ? (
                      createConcept && segment.text !== 'Missing concept' ? (
                        <button key={position} type="button" tabIndex={-1} className="note-unlinked" title="Not a concept yet: click to create it" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); setDraftError(null); setDraft({ blockId: block.id, name: segment.text, typed: false }); }}>{segment.text}</button>
                      ) : <span key={position} className="note-unlinked" title="No concept with this name">{segment.text}</span>
                    ) : segment.kind === 'item' ? (
                      <button key={position} type="button" tabIndex={-1} className="note-concept note-item" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onOpenItem?.(segment.item, segment.id); }}>{segment.name}</button>
                    ) : segment.kind === 'math' ? <MathText key={position} tex={segment.tex} display={segment.display} />
                      : segment.kind === 'bold' ? <strong key={position}>{segment.text}</strong>
                      : segment.kind === 'italic' ? <em key={position}>{segment.text}</em>
                        : <span key={position}>{segment.text}</span>,
                  ) : blocks.length === 1 ? <span className="note-placeholder">Start typing. Enter adds a bullet, Tab indents, [[ links a concept.</span> : null}
                </div>
              )}
              {sending === block.id && block.kind === 'send' && onPromote && (
                <SendPopover
                  name={plainName(block.text, byId)}
                  guess={guessSendKind(blocks, index, byId)}
                  concepts={concepts}
                  entries={entries}
                  suggest={suggest ? () => flush().then(() => suggest(block.id)) : undefined}
                  onSend={async (request) => { await flush(); await onPromote(block.id, request); setSending(null); }}
                  onLater={() => { later.current.add(block.id); setSending(null); }}
                  onUnmark={() => { setKind(block.id, undefined); setSending(null); }}
                />
              )}
            </div>
            {draft?.blockId === block.id && createConcept && (
              <ConceptDraft
                key={draft.name}
                name={draft.name}
                depth={block.depth + 1}
                concepts={concepts}
                busy={draftBusy}
                error={draftError}
                onDone={(details) => void finishDraft(details)}
                onCancel={cancelDraft}
                onPick={(concept) => linkDraft(draft, concept)}
              />
            )}
            </Fragment>
          );
        })}
      </div>
      {children}
    </div>
  );
}
