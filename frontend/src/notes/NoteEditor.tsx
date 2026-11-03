import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

import { api } from '../api/client';
import type { Concept, NoteBlock, NoteDetail } from '../types';
import { historyStore } from '../workspace/history';
import {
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
  segments,
  split,
  toEditable,
  toggleCollapsed,
  toStored,
  visibleIndices,
} from './outline';

const SAVE_DELAY_MS = 600;

type Props = {
  note: NoteDetail;
  concepts: Concept[];
  /** Put the cursor in the title, e.g. right after "New note". */
  focusTitle?: boolean;
  onRename: (name: string) => Promise<void>;
  onOpenConcept: (conceptId: number) => void;
  onError: (message: string | null) => void;
};

type Picker = { blockId: string; start: number; query: string; active: number };

/** A note with only its starting empty bullet is saved as an empty outline. */
const payloadOf = (blocks: NoteBlock[]) => (blocks.length === 1 && !blocks[0].text && !blocks[0].depth ? [] : blocks);

/**
 * Outline editor. Each bullet shows formatted text (bold, italic, concept chips); the bullet being edited becomes a
 * plain textarea with the raw text, so formatting and [[links]] stay simple to type. Changes save on their own a
 * moment after typing stops, and every save until focus leaves the note joins one Undo step.
 */
export function NoteEditor({ note, concepts, focusTitle, onRename, onOpenConcept, onError }: Props) {
  const [blocks, setBlocks] = useState<NoteBlock[]>(() => (note.blocks.length ? note.blocks : [emptyBlock()]));
  const [title, setTitle] = useState(note.name);
  const [editing, setEditing] = useState<string | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const focusRequest = useRef<{ id: string; caret: number | 'end' } | null>(null);
  const latest = useRef(blocks);
  latest.current = blocks;
  const saved = useRef(JSON.stringify(note.blocks));
  const timer = useRef<number | undefined>(undefined);
  const group = useRef<number | undefined>(undefined);
  const session = useRef(0);
  const callbacks = useRef({ onError });
  callbacks.current = { onError };

  const byId = useMemo(() => new Map(concepts.map((concept) => [concept.id, concept])), [concepts]);
  const byName = useMemo(() => new Map(concepts.map((concept) => [concept.name.toLowerCase(), concept])), [concepts]);
  const shown = useMemo(() => visibleIndices(blocks), [blocks]);

  function save() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const payload = payloadOf(latest.current);
    const serialized = JSON.stringify(payload);
    if (serialized === saved.current) return;
    saved.current = serialized;
    const started = session.current;
    void api.updateNote(note.id, { blocks: payload }, group.current)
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
    const options = picker?.blockId === block.id ? matchConcepts(concepts, picker.query) : [];

    if (options.length && picker) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setPicker({ ...picker, active: (picker.active + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length });
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        chooseConcept(index, element, options[picker.active] ?? options[0]);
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
      <input
        ref={titleInput}
        className="note-title"
        aria-label="Note title"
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
          const isEditing = editing === block.id;
          const options = isEditing && picker?.blockId === block.id ? matchConcepts(concepts, picker.query) : [];
          return (
            <div key={block.id} className="note-block" role="listitem" aria-level={block.depth + 1} style={{ paddingLeft: block.depth * 22 }} data-testid="note-block">
              {parent ? (
                <button
                  type="button"
                  className="note-toggle"
                  aria-label={block.collapsed ? 'Expand' : 'Collapse'}
                  aria-expanded={!block.collapsed}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => update(toggleCollapsed(blocks, index))}
                >
                  {block.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
              ) : <span className="note-toggle-space" />}
              <span className={`note-bullet${parent && block.collapsed ? ' note-bullet-collapsed' : ''}`} aria-hidden="true" />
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
                      {options.map((concept, position) => (
                        <li
                          key={concept.id}
                          role="option"
                          aria-selected={position === picker.active}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            const element = root.current?.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${block.id}"]`);
                            if (element) chooseConcept(index, element, concept);
                          }}
                        >
                          {concept.name}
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
                  {block.text ? segments(block.text, byId).map((segment, position) =>
                    segment.kind === 'concept' ? (
                      <button key={position} type="button" tabIndex={-1} className="note-concept" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onOpenConcept(segment.id); }}>{segment.name}</button>
                    ) : segment.kind === 'unlinked' ? (
                      <span key={position} className="note-unlinked" title="No concept with this name">{segment.text}</span>
                    ) : segment.kind === 'bold' ? <strong key={position}>{segment.text}</strong>
                      : segment.kind === 'italic' ? <em key={position}>{segment.text}</em>
                        : <span key={position}>{segment.text}</span>,
                  ) : blocks.length === 1 ? <span className="note-placeholder">Start typing. Enter adds a bullet, Tab indents, [[ links a concept.</span> : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
