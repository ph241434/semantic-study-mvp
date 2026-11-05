import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

import type { Concept, ConceptType } from '../types';
import { LinkGhost } from './LinkGhost';
import { linkOptions, linkQuery, similarConcepts } from './outline';

export type NewConcept = {
  name: string;
  concept_type: ConceptType;
  description: string;
  relation: { type: string; target_id: number } | null;
  /** Concepts cited near it in the note, which help decide the folder it is filed in. */
  near?: number[];
};

/** What was written in the two faded bullets, as typed (links by name). A slot left blank is ''. */
export type DraftDetails = { summary: string; relation: string };

type Props = {
  name: string;
  /** Depth of the faded bullets: one deeper than the bullet citing the new concept. */
  depth: number;
  concepts: Concept[];
  busy: boolean;
  error: string | null;
  onDone: (details: DraftDetails) => void;
  /** Backspace in the first, empty bullet: no concept, the name stays as plain text. */
  onCancel: () => void;
  /** "Did you mean": link an existing concept instead. */
  onPick: (concept: Concept) => void;
};

const RELATION_START = '/uses [[';
/** Nothing but (part of) the starting "/uses [[" is as good as blank. */
const isBlankRelation = (text: string) => /^\s*\/?([A-Za-z][\w -]*?)?\s*(::)?\s*(\[\[)?\s*(\]\])?\s*$/.test(text);

type Completion = { start: number; query: string; caret: number; active: number };

/**
 * A concept that was just cited by a new name asks for its details the way a code snippet does: two faded bullets
 * under the line, "what it is…" and "/uses [[…]]", that you type into and Tab through. Whatever is left blank
 * disappears; Esc or clicking away finishes with what's there.
 */
export function ConceptDraft({ name, depth, concepts, busy, error, onDone, onCancel, onPick }: Props) {
  const [summary, setSummary] = useState('');
  const [relation, setRelation] = useState('');
  const [completion, setCompletion] = useState<Completion | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLTextAreaElement>(null);
  const second = useRef<HTMLTextAreaElement>(null);
  const finished = useRef(false);
  const similar = useMemo(() => similarConcepts(concepts, name), [concepts, name]);
  const options = completion ? linkOptions(concepts, completion.query, false) : [];

  useEffect(() => { first.current?.focus(); }, []);
  // A failed creation can be tried again.
  useEffect(() => { finished.current = false; }, [error]);
  useLayoutEffect(() => {
    for (const element of [first.current, second.current]) {
      if (!element) continue;
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight}px`;
    }
  });

  function done() {
    if (finished.current || busy) return;
    finished.current = true;
    onDone({ summary: summary.trim(), relation: isBlankRelation(relation) ? '' : relation.trim() });
  }

  function changeRelation(value: string, caret: number) {
    setRelation(value);
    const open = linkQuery(value, caret);
    setCompletion(open ? { ...open, caret, active: 0 } : null);
  }

  function accept() {
    const option = completion ? options[completion.active] ?? options[0] : undefined;
    if (!completion || option?.kind !== 'concept') return;
    const rest = relation.slice(completion.caret).replace(/^\]\]/, '');
    setRelation(`${relation.slice(0, completion.start)}[[${option.concept.name}]]${rest}`);
    setCompletion(null);
  }

  function keyDownSummary(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) { event.preventDefault(); second.current?.focus(); return; }
    if (event.key === 'Tab') { event.preventDefault(); return; }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); done(); return; }
    if (event.key === 'Backspace' && !summary && isBlankRelation(relation)) {
      event.preventDefault();
      finished.current = true;
      onCancel();
    }
  }

  function keyDownRelation(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (completion && options.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setCompletion({ ...completion, active: (completion.active + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length });
        return;
      }
      if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) { event.preventDefault(); accept(); return; }
    }
    if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) { event.preventDefault(); done(); return; }
    if (event.key === 'Tab') { event.preventDefault(); first.current?.focus(); return; }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (completion && options.length) setCompletion(null);
      else done();
    }
  }

  function leave(event: FocusEvent<HTMLDivElement>) {
    if (group.current?.contains(event.relatedTarget as Node | null)) return;
    done();
  }

  const indent = { paddingLeft: depth * 22 };
  return (
    <div ref={group} className="note-draft" role="group" aria-label={`New concept: ${name}`} onBlur={leave} onMouseDown={(event) => event.stopPropagation()}>
      <div className="note-block note-draft-row" style={indent}>
        <span className="note-toggle-space" />
        <span className="note-bullet note-bullet-draft" aria-hidden="true" />
        <div className="note-input-wrap">
          <textarea
            ref={first}
            className="note-input note-draft-input"
            rows={1}
            aria-label="What it is"
            placeholder="what it is… (an algorithm, a definition — in one line)"
            maxLength={500}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            onKeyDown={keyDownSummary}
          />
        </div>
      </div>
      <div className="note-block note-draft-row" style={indent}>
        <span className="note-toggle-space" />
        <span className="note-bullet note-bullet-draft" aria-hidden="true" />
        <div className="note-input-wrap">
          <textarea
            ref={second}
            className="note-input note-draft-input"
            rows={1}
            aria-label="What it connects to"
            placeholder="/uses [[…]]"
            maxLength={500}
            value={relation}
            onFocus={() => { if (!relation) changeRelation(RELATION_START, RELATION_START.length); }}
            onChange={(event) => changeRelation(event.target.value, event.target.selectionStart)}
            onKeyDown={keyDownRelation}
          />
          {completion && <LinkGhost value={relation} caret={completion.caret} query={completion.query} options={options} active={completion.active} onAccept={accept} />}
        </div>
      </div>
      <div className="note-draft-hint" style={{ paddingLeft: depth * 22 + 40 }}>
        {similar.length > 0 && (
          <span className="note-draft-similar">
            Did you mean
            {similar.map((concept) => <button key={concept.id} type="button" onClick={() => onPick(concept)}>{concept.name}</button>)}
          </span>
        )}
        {error ? <span className="flow-error" role="alert">{error}</span>
          : <span>{busy ? 'Creating…' : `New concept “${name}” · Tab: next · Esc: done · leave blank to skip`}</span>}
      </div>
    </div>
  );
}
