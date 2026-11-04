import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';

import { api } from '../api/client';
import type { Concept, NoteBlock } from '../types';
import { historyStore } from '../workspace/history';
import { CreateConceptPopover, type NewConcept } from './CreateConceptPopover';
import { MathText } from './MathText';
import {
  collapsedAncestors,
  emptyBlock,
  hasChildren,
  indent,
  insertBefore,
  linkQuery,
  matchConcepts,
  mergeIntoPrevious,
  move,
  normalize,
  outdent,
  relationPrefix,
  segments,
  split,
  toEditable,
  toggleCollapsed,
  toStored,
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
};

type Picker = { blockId: string; start: number; query: string; active: number };
type PickerOption = { kind: 'concept'; concept: Concept } | { kind: 'create'; name: string };
/** A [[name]] being turned into a concept: typed just now (at start, `length` characters) or an unlinked chip. */
type Creating = { blockId: string; name: string; typed?: { start: number; length: number } };

/** A note with only its starting empty bullet is saved as an empty outline. */
const payloadOf = (blocks: NoteBlock[]) => (blocks.length === 1 && !blocks[0].text && !blocks[0].depth ? [] : blocks);

/**
 * Outline editor. Each bullet shows formatted text (bold, italic, concept chips); the bullet being edited becomes a
 * plain textarea with the raw text, so formatting and [[links]] stay simple to type. Changes save on their own a
 * moment after typing stops, and every save until focus leaves the note joins one Undo step.
 */
export function NoteEditor({ note, concepts, save: saveBlocks, createConcept, titleLabel = 'Note title', header, children, focusTitle, onRename, onOpenConcept, onError, highlight }: Props) {
  const [blocks, setBlocks] = useState<NoteBlock[]>(() => (note.blocks.length ? note.blocks : [emptyBlock()]));
  const [title, setTitle] = useState(note.name);
  const [editing, setEditing] = useState<string | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [creating, setCreating] = useState<Creating | null>(null);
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
    void write(payload, group.current)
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
    next[index] = { ...block, text: toStored(editable, byName) };
    update(next);
    const open = linkQuery(editable, caret);
    setPicker(open ? { blockId: block.id, start: open.start, query: open.query, active: 0 } : null);
  }

  /** The [[ picker: matching concepts, then "Create" when the name is not a concept yet. */
  function pickerOptions(query: string): PickerOption[] {
    const options: PickerOption[] = matchConcepts(concepts, query).map((concept) => ({ kind: 'concept', concept }));
    const name = query.trim();
    if (createConcept && name && !byName.has(name.toLowerCase())) options.push({ kind: 'create', name });
    return options;
  }

  function choose(index: number, element: HTMLTextAreaElement, option: PickerOption) {
    if (option.kind === 'concept') { chooseConcept(index, element, option.concept); return; }
    if (!picker) return;
    setCreating({ blockId: blocks[index].id, name: option.name, typed: { start: picker.start, length: element.selectionStart - picker.start } });
    setPicker(null);
  }

  /** Ends a concept creation: the cited name links conceptId, or stays plain text when null. */
  function finishCreating(conceptId: number | null, conceptName?: string) {
    const target = creating;
    setCreating(null);
    if (!target) return;
    const index = latest.current.findIndex((item) => item.id === target.blockId);
    if (index < 0) return;
    const current = latest.current[index];
    let editable = toEditable(current.text, byId);
    let caret: number | 'end' = 'end';
    if (target.typed && editable.startsWith('[[', target.typed.start)) {
      const end = target.typed.start + target.typed.length;
      const closed = editable.startsWith(']]', end) ? end + 2 : end;
      const replacement = conceptId !== null ? `[[c:${conceptId}]]` : `[[${target.name}]]`;
      editable = editable.slice(0, target.typed.start) + replacement + editable.slice(closed);
      caret = target.typed.start + (conceptId !== null ? `[[${conceptName ?? target.name}]]`.length : replacement.length);
    } else if (conceptId !== null) {
      editable = editable.replace(`[[${target.name}]]`, `[[c:${conceptId}]]`);
    } else {
      return;
    }
    const next = latest.current.slice();
    next[index] = { ...current, text: toStored(editable, byName) };
    update(next);
    if (target.typed) edit(current.id, caret);
  }

  function chooseConcept(index: number, element: HTMLTextAreaElement, concept: Concept) {
    if (!picker) return;
    const value = element.value;
    const caret = element.selectionStart;
    const inserted = `[[${concept.name}]]`;
    const editable = value.slice(0, picker.start) + inserted + value.slice(caret);
    const next = blocks.slice();
    next[index] = { ...blocks[index], text: toStored(editable, byName) };
    update(next);
    setPicker(null);
    focusRequest.current = { id: blocks[index].id, caret: picker.start + inserted.length };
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
            <div key={block.id} className={`note-block${flash === block.id ? ' note-block-flash' : ''}`} role="listitem" aria-level={block.depth + 1} style={{ paddingLeft: block.depth * 22 }} data-testid="note-block" data-block-row={block.id}>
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
              <span className={`note-bullet${parent && folded ? ' note-bullet-collapsed' : ''}`} aria-hidden="true" />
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
                    <ul className="note-picker" role="listbox" aria-label="Link a concept">
                      {options.map((option, position) => (
                        <li
                          key={option.kind === 'concept' ? option.concept.id : 'create'}
                          role="option"
                          className={option.kind === 'create' ? 'note-picker-create' : undefined}
                          aria-selected={position === picker.active}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            const element = root.current?.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${block.id}"]`);
                            if (element) choose(index, element, option);
                          }}
                        >
                          {option.kind === 'concept' ? option.concept.name : `Create "${option.name}"`}
                        </li>
                      ))}
                    </ul>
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
                  {block.text ? segments(relation ? relation.rest : block.text, byId).map((segment, position) =>
                    segment.kind === 'concept' ? (
                      <button key={position} type="button" tabIndex={-1} className="note-concept" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onOpenConcept(segment.id); }}>{segment.name}</button>
                    ) : segment.kind === 'unlinked' ? (
                      createConcept && segment.text !== 'Missing concept' ? (
                        <button key={position} type="button" tabIndex={-1} className="note-unlinked" title="Not a concept yet: click to create it" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); setCreating({ blockId: block.id, name: segment.text }); }}>{segment.text}</button>
                      ) : <span key={position} className="note-unlinked" title="No concept with this name">{segment.text}</span>
                    ) : segment.kind === 'math' ? <MathText key={position} tex={segment.tex} display={segment.display} />
                      : segment.kind === 'bold' ? <strong key={position}>{segment.text}</strong>
                      : segment.kind === 'italic' ? <em key={position}>{segment.text}</em>
                        : <span key={position}>{segment.text}</span>,
                  ) : blocks.length === 1 ? <span className="note-placeholder">Start typing. Enter adds a bullet, Tab indents, [[ links a concept.</span> : null}
                </div>
              )}
              {creating?.blockId === block.id && createConcept && (
                <CreateConceptPopover
                  name={creating.name}
                  concepts={concepts}
                  onCreate={async (details) => { const created = await createConcept(details); finishCreating(created.id, created.name); }}
                  onPick={(concept) => finishCreating(concept.id, concept.name)}
                  onCancel={() => finishCreating(null)}
                />
              )}
            </div>
          );
        })}
      </div>
      {children}
    </div>
  );
}
