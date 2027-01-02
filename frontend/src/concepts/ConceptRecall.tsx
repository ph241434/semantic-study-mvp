import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '../api/client';
import { MathText } from '../notes/MathText';
import { segments, type ItemNames } from '../notes/outline';
import type { Concept, ConceptRecallPage, Rating } from '../types';
import { dayCount, GRADES } from './grades';

type State = 'hidden' | 'checking' | Rating;

type Props = {
  /** The concepts to go through, in order. */
  conceptIds: number[];
  /** Only the answers that are due, rather than everything recall asks about. */
  dueOnly: boolean;
  concepts: Concept[];
  items?: ItemNames;
  onPreviewConcept: (conceptId: number) => void;
  onOpenPage: (conceptId: number) => void;
  /** An answer was saved. */
  onAnswered: () => void;
  onClose: () => void;
};

/**
 * Recall for concepts: a concept's name and the attributes chosen in Settings, with what its page says under them left
 * out. Say each one to yourself, check it, and grade how it went; each grade shows when the answer is asked again.
 */
export function ConceptRecall({ conceptIds, dueOnly, concepts, items, onPreviewConcept, onOpenPage, onAnswered, onClose }: Props) {
  const [at, setAt] = useState(0);
  const [page, setPage] = useState<ConceptRecallPage | null>(null);
  const [states, setStates] = useState<Record<string, State>>({});
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const byId = useMemo(() => new Map(concepts.map((item) => [item.id, item])), [concepts]);
  const conceptId = conceptIds[at];
  const last = at >= conceptIds.length - 1;

  useEffect(() => {
    let active = true;
    setPage(null);
    setStates({});
    setError(null);
    api.conceptRecall(conceptId)
      .then((next) => { if (active) setPage(dueOnly ? { ...next, questions: next.questions.filter((item) => item.due) } : next); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : 'Could not open the concept'); });
    return () => { active = false; };
  }, [conceptId, dueOnly]);

  // The keyboard goes from one thing to do to the next: check an answer, grade it, and so on to the end.
  useEffect(() => { root.current?.querySelector<HTMLElement>('[data-next]')?.focus(); }, [page, states]);

  const questions = page?.questions ?? [];
  const stateOf = (attribute: string): State => states[attribute] ?? 'hidden';
  const set = (attribute: string, state: State) => setStates((current) => ({ ...current, [attribute]: state }));
  const next = questions.find((item) => stateOf(item.attribute) === 'checking') ?? questions.find((item) => stateOf(item.attribute) === 'hidden');
  const left = questions.filter((item) => stateOf(item.attribute) === 'hidden' || stateOf(item.attribute) === 'checking').length;
  const missed = questions.filter((item) => stateOf(item.attribute) === 'AGAIN').length;

  function answer(attribute: string, grade: Rating) {
    set(attribute, grade);
    setError(null);
    api.recordConceptRecall(conceptId, attribute, grade).then(onAnswered).catch((err) => {
      set(attribute, 'checking');
      setError(err instanceof Error ? err.message : 'Could not save the answer');
    });
  }

  const reads = (text: string) => segments(text, byId, items).map((part, index) => (
    part.kind === 'math' ? <MathText key={index} tex={part.tex} display={part.display} />
      : part.kind === 'concept' ? <button key={index} type="button" className="note-concept" data-concept={part.id} onClick={() => onPreviewConcept(part.id)}>{part.name}</button>
        : <span key={index}>{'text' in part ? part.text : part.name}</span>
  ));

  return (
    <section ref={root} className="concept-recall" aria-label="Concept recall" data-testid="concept-recall">
      <div className="concept-recall-page">
        {page && <h1>{page.name}</h1>}
        {!page && !error && <p role="status">Loading…</p>}
        {page && !questions.length && <p>Nothing to ask about here now.</p>}
        {questions.map((item) => {
          const state = stateOf(item.attribute);
          const upNext = next === item;
          return (
            <div
              key={item.attribute}
              className="concept-recall-question"
              role="group"
              aria-label={item.attribute}
              onKeyDown={(event) => {
                const grade = GRADES[Number(event.key) - 1];
                if (state !== 'checking' || !grade || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
                event.preventDefault();
                answer(item.attribute, grade.value);
              }}
            >
              <span className="note-attribute">{item.attribute}</span>
              {state === 'hidden'
                ? <button type="button" className="flow-btn" data-next={upNext || undefined} aria-label={`Check ${item.attribute}`} onClick={() => set(item.attribute, 'checking')}>Check</button>
                : <>
                    <div className="concept-recall-answer">
                      {item.lines.map((line, index) => <p key={index} style={{ paddingLeft: `${line.depth * 22}px` }}>{reads(line.text)}</p>)}
                    </div>
                    {state === 'checking'
                      ? <span className="concept-recall-mark">
                          {GRADES.map((grade) => (
                            <button key={grade.value} type="button" className="flow-btn" data-next={(upNext && grade.value === 'GOOD') || undefined} onClick={() => answer(item.attribute, grade.value)}>
                              {grade.label} <small>{dayCount(item.intervals[grade.value])}</small>
                            </button>
                          ))}
                        </span>
                      : <span className="concept-recall-mark">{GRADES.find((grade) => grade.value === state)?.label} · again in {dayCount(item.intervals[state])}</span>}
                  </>}
            </div>
          );
        })}
        {error && <p role="alert" className="flow-error">{error}</p>}
        <footer>
          <span role="status">
            {conceptIds.length > 1 && `Concept ${at + 1} of ${conceptIds.length}. `}
            {questions.length > 0 && (left ? `${left} left.` : `You remembered ${questions.length - missed} of ${questions.length}.`)}
          </span>
          {!last && <button type="button" className="flow-btn" data-next={(page && !left) || undefined} onClick={() => setAt(at + 1)}>Next concept</button>}
          <button type="button" className="flow-btn" onClick={() => onOpenPage(conceptId)}>Open page</button>
          <button type="button" className="flow-btn" data-next={(last && page && !left) || undefined} onClick={onClose}>{last && !left ? 'Done' : 'End'}</button>
        </footer>
      </div>
    </section>
  );
}
