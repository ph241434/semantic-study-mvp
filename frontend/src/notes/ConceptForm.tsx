import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

import { folderPaths } from '../flowchart/FlowForms';
import type { Concept, KnowledgeEntry } from '../types';
import { MathText } from './MathText';
import { attributeName } from './attributes';
import { attributeKey, type Attribute } from './newConcept';
import { linkQuery, linksStored, matchConcepts, segments, similarConcepts } from './outline';
import { folderLabel } from './sendLine';
import { MOD } from '../workspace/shortcuts';

/** Where the keyboard goes from the first or last labelled line. */
type Way = 'next' | 'back';
type Choice = { label: string; value: string; note?: string };

/** Each line's place, for the keyboard: "a:question" for an attribute, then the one that adds another. */
export type ConceptPart = `a:${string}` | 'add' | 'notes' | 'folder' | 'create';
const indentOf = (depth: number) => ({ paddingLeft: depth * 22 + 28 });

/** Puts the cursor in one of a new concept's labelled lines. */
export function focusPart(root: ParentNode | null, formId: string, part: ConceptPart | 'first') {
  root?.querySelector<HTMLElement>(part === 'first' ? `[data-concept-part^="${formId}:"]` : `[data-concept-part="${formId}:${part}"]`)?.focus();
}

type PartProps = {
  formId: string;
  part: ConceptPart;
  label: string;
  value: string;
  placeholder: string;
  choices: (text: string, caret: number) => Choice[];
  /** What picking a choice makes of the text (and whether to stay on the line, to add more). */
  pick: (choice: Choice, text: string, caret: number) => { text: string; stay: boolean };
  /** Whether what's typed is only part of a choice, so that Tab takes the first one. */
  partial: (text: string, caret: number) => boolean;
  /** How the text reads while it isn't being written (maths typeset); null shows it as typed. */
  view?: ReactNode;
  /** What's wrong with what's typed, shown next to it. */
  remark?: string | null;
  onChange: (text: string) => void;
  onMove: (way: Way) => void;
  /** Tab or Enter with no choice taken; goes to the next line unless given. */
  onEnter?: (text: string) => void;
  /** Backspace in it while blank; goes to the line before unless given. */
  onErase?: () => void;
  onDone: () => void;
};

/** One labelled line. Its choices show under it while you write in it: ↑↓ and Tab, or a click, take one. */
function Part({ formId, part, label, value, placeholder, choices, pick, partial, view, remark, onChange, onMove, onEnter, onErase, onDone }: PartProps) {
  const attribute = part.startsWith('a:');
  const [text, setText] = useState<string | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(-1);
  const [closed, setClosed] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const takeFocus = useRef(false);
  const shown = text ?? value;
  const options = text === null || closed ? [] : choices(text, caret);
  const current = active >= 0 ? Math.min(active, options.length - 1) : options.length && partial(shown, caret) ? 0 : -1;

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    if (takeFocus.current) {
      takeFocus.current = false;
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    }
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  });

  function change(next: string, at: number) {
    setText(next);
    setCaret(at);
    setActive(-1);
    setClosed(false);
    onChange(next);
  }
  function take(choice: Choice) {
    const result = pick(choice, shown, caret);
    change(result.text, result.text.length);
    setClosed(true);
    if (!result.stay) onMove('next');
    else takeFocus.current = true;
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const down = event.key === 'ArrowDown';
    if (down || event.key === 'ArrowUp') {
      if (options.length) {
        event.preventDefault();
        setActive(down ? (current + 1) % options.length : (current <= 0 ? options.length : current) - 1);
        return;
      }
      const { value: typed, selectionStart } = event.currentTarget;
      if (down ? typed.slice(selectionStart).includes('\n') : typed.slice(0, selectionStart).includes('\n')) return;
      event.preventDefault();
      onMove(down ? 'next' : 'back');
      return;
    }
    if (event.key === 'Tab' && event.shiftKey) { event.preventDefault(); onMove('back'); return; }
    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault();
      if (options[current]) take(options[current]);
      else if (onEnter) onEnter(shown);
      else onMove('next');
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (options.length) setClosed(true);
      else onDone();
      return;
    }
    if (event.key === 'Backspace' && !shown) { event.preventDefault(); if (onErase) onErase(); else onMove('back'); }
  }

  const list = `concept-part-${formId}-${part.replace(/[^a-z0-9]+/gi, '-')}`;
  return (
    <div className={part === 'add' ? 'concept-form-row concept-form-wide' : 'concept-form-row'}>
      <span
        className={`concept-form-label ${attribute ? 'note-attribute' : 'note-relation'}`}
        aria-hidden="true"
        onMouseDown={(event) => { event.preventDefault(); (event.currentTarget.nextElementSibling?.querySelector('[data-concept-part]') as HTMLElement | null)?.focus(); }}
      >{part === 'folder' ? 'in' : label}</span>
      <div className="concept-form-value">
        {view && text === null ? (
          <div className="note-text" role="textbox" aria-label={label} tabIndex={0} data-concept-part={`${formId}:${part}`} onFocus={() => { takeFocus.current = true; setText(value); setCaret(value.length); }}>{view}</div>
        ) : (
          <textarea
            ref={input}
            className="note-input"
            rows={1}
            aria-label={label}
            role={attribute ? undefined : 'combobox'}
            aria-expanded={attribute ? undefined : options.length > 0}
            aria-controls={options.length ? list : undefined}
            data-concept-part={`${formId}:${part}`}
            placeholder={placeholder}
            maxLength={attribute ? 2000 : part === 'add' ? 61 : 200}
            value={shown}
            onFocus={(event) => { if (text === null) { setText(value); setCaret(value.length); setActive(-1); setClosed(false); event.currentTarget.setSelectionRange(value.length, value.length); } }}
            onBlur={() => setText(null)}
            onChange={(event) => change(attribute ? event.target.value : event.target.value.replace(/\n/g, ' '), event.target.selectionStart)}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={keyDown}
          />
        )}
        {remark && <span className="concept-form-remark" role="status">{remark}</span>}
        {options.length > 0 && (
          <div className="concept-form-choices" id={list} role="listbox" aria-label={`Choices for ${label}`}>
            {options.map((choice, index) => (
              <button key={`${choice.value}-${choice.note ?? ''}`} type="button" role="option" tabIndex={-1} aria-selected={index === current} onMouseDown={(event) => event.preventDefault()} onClick={() => take(choice)}>
                {choice.label}{choice.note && <small>{choice.note}</small>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

type FieldsProps = {
  formId: string;
  attributes: Attribute[];
  /** Whether it is being written: blank lines and the ones that add more only show then. */
  open: boolean;
  concepts: Concept[];
  /** Attributes used before, offered by name, and short values each has had. */
  known: string[];
  valuesOf: (key: string) => string[];
  onChange: (key: string, text: string) => void;
  onAdd: (label: string) => void;
  onRemove: (key: string) => void;
  /** Tab past the last line, or back before the first. */
  onLeave: (way: Way) => void;
  onDone: () => void;
};

/**
 * The lines of a new concept: the attributes whoever keeps the notebook chose, and one to add any other by name. The
 * names are theirs, and none has to be filled in. children: its notes, shown while it's being written.
 */
function Fields({ formId, attributes, open, concepts, known, valuesOf, onChange, onAdd, onRemove, onLeave, onDone, children }: FieldsProps & { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState('');
  /** An attribute just added: the cursor goes to it once its line is there. */
  const added = useRef<string | null>(null);
  const byId = useMemo(() => new Map(concepts.map((concept) => [concept.id, concept])), [concepts]);
  const byName = useMemo(() => new Map(concepts.map((concept) => [concept.name.toLowerCase(), concept])), [concepts]);
  const order: ConceptPart[] = [...attributes.map((item): ConceptPart => `a:${item.key}`), 'add'];
  const move = (part: ConceptPart) => (way: Way) => {
    const to = order[order.indexOf(part) + (way === 'next' ? 1 : -1)];
    if (to) focusPart(root.current, formId, to);
    else onLeave(way);
  };
  useEffect(() => {
    if (added.current === null || !attributes.some((item) => item.key === added.current)) return;
    focusPart(root.current, formId, `a:${added.current}`);
    added.current = null;
  }, [attributes, formId]);

  function add(text: string) {
    const name = attributeName(text);
    if (!name) { if (!text.trim()) move('add')('next'); return; }
    const key = attributeKey(name);
    setAdding('');
    if (attributes.some((item) => item.key === key)) { focusPart(root.current, formId, `a:${key}`); return; }
    added.current = key;
    onAdd(name);
  }

  const free = known.filter((name) => !attributes.some((item) => item.key === attributeKey(name)));

  return (
    <div ref={root} className="concept-form-lines">
      {attributes.filter((item) => open || item.value.trim()).map((item) => {
        const part: ConceptPart = `a:${item.key}`;
        return (
          <Part
            key={item.key}
            formId={formId}
            part={part}
            label={item.label}
            value={item.value}
            placeholder="Empty"
            view={/\$|\[\[/.test(item.value) ? segments(linksStored(item.value, byName), byId).map((segment, index) => (segment.kind === 'math' ? <MathText key={index} tex={segment.tex} display={segment.display} />
              : segment.kind === 'concept' ? <span key={index} className="note-concept" data-concept={segment.id}>{segment.name}</span>
                : <span key={index} className={segment.kind === 'unlinked' ? 'note-unlinked' : undefined}>{'text' in segment ? segment.text : segment.name}</span>)) : null}
            choices={(text, caret) => {
              const open = linkQuery(text, caret);
              if (open) return open.query.trim() ? matchConcepts(concepts, open.query, 5).map((concept) => ({ label: concept.name, value: concept.name })) : [];
              const typed = text.trim().toLowerCase();
              return valuesOf(item.key).filter((value) => value.toLowerCase().startsWith(typed) && value.toLowerCase() !== typed).slice(0, 5).map((value) => ({ label: value, value }));
            }}
            // Only a [[link is finished by Tab; a value used before has to be picked, so Tab never changes what you wrote.
            partial={(text, caret) => linkQuery(text, caret) !== null}
            pick={(choice, text, caret) => {
              const open = linkQuery(text, caret);
              return open ? { text: `${text.slice(0, open.start)}[[${choice.value}]]${text.slice(caret).replace(/^\]\]/, '')}`, stay: true } : { text: choice.value, stay: false };
            }}
            onChange={(text) => onChange(item.key, text)}
            onMove={move(part)}
            onErase={item.added ? () => { move(part)('back'); onRemove(item.key); } : undefined}
            onDone={onDone}
          />
        );
      })}
      {open && (
        <Part
          formId={formId}
          part="add"
          label="+"
          value={adding}
          placeholder="Add an attribute"
          choices={(text) => {
            const typed = text.replace(/^\s*\//, '').trim().toLowerCase();
            return free.filter((name) => name.toLowerCase().startsWith(typed) && name.toLowerCase() !== typed).slice(0, 6).map((name) => ({ label: name, value: name }));
          }}
          // Tab finishes a name used before, as in the / menu; Esc first keeps a shorter one of your own.
          partial={(text) => Boolean(text.trim())}
          remark={adding.trim() && !attributeName(adding) ? "A name starts with a letter and has only letters, numbers, spaces, - ' and ?" : null}
          pick={(choice) => { add(choice.value); return { text: '', stay: true }; }}
          onChange={setAdding}
          onMove={move('add')}
          onEnter={add}
          onDone={onDone}
        />
      )}
      {open && children}
    </div>
  );
}

type FolderProps = {
  folder: string;
  entries: KnowledgeEntry[];
  /** The folder it probably belongs in, used when none is written. */
  folderGuess: string | null;
  onFolder: (text: string) => void;
};

/** "in Graphs", next to Create: the folder it goes in. It is chosen already; writing another changes it. */
function FolderPart({ formId, folder, entries, folderGuess, onFolder, onMove, onDone }: FolderProps & { formId: string; onMove: (way: Way) => void; onDone: () => void }) {
  const folders = (text: string): Choice[] => {
    const typed = text.trim().toLowerCase();
    const all = folderPaths(entries).filter((item) => item.path !== 'Inbox')
      .map((item) => ({ path: item.path, label: folderLabel(item.id, entries) ?? item.path }));
    const matching = typed ? [...all.filter((item) => item.label.toLowerCase().startsWith(typed)), ...all.filter((item) => !item.label.toLowerCase().startsWith(typed) && item.path.toLowerCase().includes(typed))]
      : [...all.filter((item) => item.label === folderGuess), ...all.filter((item) => item.label !== folderGuess)];
    const choices: Choice[] = matching.slice(0, 5).map((item) => ({ label: item.label, value: item.label, note: !typed && item.label === folderGuess ? 'suggested' : undefined }));
    if (typed && typed !== 'inbox' && !all.some((item) => item.label.toLowerCase() === typed || item.path.toLowerCase() === typed)) choices.push({ label: text.trim(), value: text.trim(), note: 'new folder' });
    return choices;
  };
  return (
    <Part
      formId={formId}
      part="folder"
      label="folder"
      value={folder}
      placeholder={folderGuess ?? 'a folder that fits'}
      choices={folders}
      partial={(text) => { const typed = text.trim().toLowerCase(); return Boolean(typed) && !folderPaths(entries).some((item) => item.path.toLowerCase() === typed || item.path.split(' / ').at(-1)?.toLowerCase() === typed); }}
      pick={(choice) => ({ text: choice.value, stay: false })}
      onChange={onFolder}
      onMove={onMove}
      onDone={onDone}
    />
  );
}

type FinishProps = FolderProps & {
  formId: string;
  depth: number;
  busy: boolean;
  error?: string | null;
  /** The concept that already has this name: what's written can go on its page instead. */
  existing?: string | null;
  onAddToExisting?: () => void;
  onCreate: () => void;
  onCancel: () => void;
  /** Back from the folder, to the lines above. */
  onBack: () => void;
  onDone: () => void;
};

/** The last line: Create, the folder it goes in, Cancel, and what's wrong. */
function Finish({ formId, depth, busy, error, existing, onAddToExisting, onCreate, onCancel, onBack, onDone, ...folder }: FinishProps) {
  const line = useRef<HTMLDivElement>(null);
  return (
    <div ref={line} className="concept-form-finish concept-own" style={indentOf(depth)}>
      {existing ? (
        <>
          <span role="status">You already have “{existing}”.</span>
          <button type="button" className="flow-btn" data-concept-part={`${formId}:create`} disabled={busy} title="Put what's written on its page (Tab, from the name)" onMouseDown={(event) => event.preventDefault()} onClick={onAddToExisting}>Add to it</button>
        </>
      ) : (
        <>
          <button type="button" className="flow-btn" data-concept-part={`${formId}:create`} disabled={busy} title={`Create it (${MOD} Enter)`} onMouseDown={(event) => event.preventDefault()} onClick={onCreate}>{busy ? 'Creating…' : 'Create'}</button>
          <FolderPart {...folder} formId={formId} onMove={(way) => { if (way === 'next') focusPart(line.current, formId, 'create'); else onBack(); }} onDone={onDone} />
        </>
      )}
      <button type="button" className="concept-form-cancel" disabled={busy} title="No concept: keep what's written as ordinary lines" onMouseDown={(event) => event.preventDefault()} onClick={onCancel}>Cancel</button>
      {error && !existing && <span className="flow-error" role="alert">{error}</span>}
    </div>
  );
}

/** Whether losing focus means going somewhere else in the app, rather than to another window for a moment. */
export const movedOn = (event: FocusEvent) => event.relatedTarget !== null || document.hasFocus();

/** Focus within a new concept's lines counts as still writing it, wherever in them it goes. */
const within = (formId: string, target: EventTarget | null) => (target as Element | null)?.closest?.(`[data-concept-form="${formId}"]`) != null;

/** A click on a blank part of it, while it shows only what's filled in, opens it for writing. */
const opens = (open: boolean, onOpen: () => void) => (event: MouseEvent<HTMLElement>) => {
  if (open || (event.target as Element).closest('[data-concept-part], button, .concept-form-label, .concept-form-choices')) return;
  event.preventDefault();
  onOpen();
};

type LineFormProps = Omit<FieldsProps, 'formId'> & {
  blockId: string;
  name: string;
  depth: number;
  hasNotes: boolean;
  onOpen: () => void;
  onFocus: () => void;
  onBlur: () => void;
  onCreate: () => void;
};

/**
 * Under a ◇ line: what it records. While you're elsewhere it shows only what's filled in; writing in it, or clicking
 * anywhere on it, shows the rest. Its notes are the ordinary lines that follow.
 */
export function ConceptLineForm({ blockId, name, depth, hasNotes, onOpen, onFocus, onBlur, onCreate, ...fields }: LineFormProps) {
  return (
    <div
      className={`concept-form concept-own${fields.open ? ' concept-form-open' : ''}`}
      role="group"
      aria-label={name.trim() ? `New concept: ${name.trim()}` : 'New concept'}
      data-concept-form={blockId}
      style={indentOf(depth)}
      onMouseDown={opens(fields.open, onOpen)}
      onFocus={onFocus}
      onBlur={(event) => { if (!within(blockId, event.relatedTarget) && movedOn(event)) onBlur(); }}
      onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onCreate(); } }}
    >
      <Fields {...fields} formId={blockId}>
        {!hasNotes && <button type="button" className="concept-form-wide concept-form-notes" data-concept-part={`${blockId}:notes`} onClick={() => fields.onLeave('next')}>Write notes</button>}
      </Fields>
    </div>
  );
}

export function ConceptLineFinish({ open, onOpen, onFocus, onBlur, ...props }: { open: boolean; onOpen: () => void; onFocus: () => void; onBlur: () => void } & FinishProps) {
  const { formId, onCreate } = props;
  return (
    <div
      data-concept-form={formId}
      onMouseDown={opens(open, onOpen)}
      onFocus={onFocus}
      onBlur={(event) => { if (!within(formId, event.relatedTarget) && movedOn(event)) onBlur(); }}
      onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onCreate(); } }}
    >
      <Finish {...props} />
    </div>
  );
}

export type CitedDraft = { attributes: Attribute[]; folder: string; notes: string };

type CitedFormProps = {
  name: string;
  depth: number;
  concepts: Concept[];
  entries: KnowledgeEntry[];
  /** The attributes every new concept starts with. */
  starting: readonly string[];
  known: string[];
  valuesOf: (key: string) => string[];
  /** The folder it probably belongs in, given what is written so far. */
  guess: (draft: CitedDraft) => string | null;
  busy: boolean;
  error: string | null;
  onCreate: (draft: CitedDraft) => void;
  /** No concept: the name stays as plain text (with whatever was written under it). */
  onCancel: (draft: CitedDraft) => void;
  /** "Did you mean": link an existing concept instead. */
  onPick: (concept: Concept) => void;
};

/** Under a line citing [[a new name]]: the same labelled lines, for a concept that has none of its own yet. */
export function CitedConceptForm({ name, depth, concepts, entries, starting, known, valuesOf, guess, busy, error, onCreate, onCancel, onPick }: CitedFormProps) {
  const [attributes, setAttributes] = useState<Attribute[]>(() => starting.map((label) => ({ key: attributeKey(label), label, value: '', added: false })));
  const [folder, setFolder] = useState('');
  const [notes, setNotes] = useState('');
  const written: CitedDraft = { attributes, folder, notes };
  const group = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  const similar = useMemo(() => similarConcepts(concepts, name), [concepts, name]);

  useEffect(() => { focusPart(group.current, 'cited', 'first'); }, []);
  // A creation that failed can be tried again.
  useEffect(() => { if (error) finished.current = false; }, [error]);

  function create() {
    if (finished.current || busy) return;
    finished.current = true;
    onCreate(written);
  }
  function cancel() {
    if (finished.current || busy) return;
    finished.current = true;
    onCancel(written);
  }
  return (
    <div
      ref={group}
      role="group"
      aria-label={`New concept: ${name}`}
      onMouseDown={(event) => event.stopPropagation()}
      onBlur={(event: FocusEvent<HTMLDivElement>) => { if (!group.current?.contains(event.relatedTarget as Node | null) && movedOn(event)) create(); }}
      onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); create(); } }}
    >
      <div className="concept-form concept-own" style={indentOf(depth)}>
        {similar.length > 0 && (
          <div className="concept-form-choices concept-form-similar">
            <span>Did you mean</span>
            {similar.map((concept) => <button key={concept.id} type="button" tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => { finished.current = true; onPick(concept); }}>{concept.name}</button>)}
          </div>
        )}
        <Fields
          formId="cited"
          attributes={attributes}
          open
          concepts={concepts}
          known={known}
          valuesOf={valuesOf}
          onChange={(key, value) => setAttributes((list) => list.map((item) => (item.key === key ? { ...item, value } : item)))}
          onAdd={(label) => setAttributes((list) => [...list, { key: attributeKey(label), label, value: '', added: true }])}
          onRemove={(key) => setAttributes((list) => list.filter((item) => item.key !== key))}
          onLeave={(way) => {
            if (way === 'next') focusPart(group.current, 'cited', 'notes');
            else if (!notes && !folder && attributes.every((item) => !item.value)) cancel();
          }}
          onDone={create}
        >
          <textarea
            className="note-input concept-form-wide"
            aria-label="notes"
            data-concept-part="cited:notes"
            rows={Math.max(1, notes.split('\n').length)}
            placeholder="Write notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            onKeyDown={(event) => {
              const part = event.key === 'Tab' && !event.shiftKey ? 'folder' : event.key === 'Tab' || (event.key === 'Backspace' && !notes) ? 'add' : null;
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); create(); }
              else if (part) { event.preventDefault(); focusPart(group.current, 'cited', part); }
            }}
          />
        </Fields>
      </div>
      <Finish
        formId="cited"
        depth={depth}
        busy={busy}
        error={error}
        folder={folder}
        entries={entries}
        folderGuess={guess(written)}
        onFolder={setFolder}
        onCreate={create}
        onCancel={cancel}
        onBack={() => focusPart(group.current, 'cited', 'notes')}
        onDone={create}
      />
    </div>
  );
}
