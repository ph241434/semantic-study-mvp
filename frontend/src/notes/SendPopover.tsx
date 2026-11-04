import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { ConceptPicker, FolderPicker } from '../flowchart/FlowForms';
import type { Concept, KnowledgeEntry, PromoteRequest, PromoteSuggestion } from '../types';
import { similarConcepts, type SendKind } from './outline';

const KINDS: { kind: SendKind; label: string; hint: string }[] = [
  { kind: 'concept', label: 'Concept page', hint: 'An idea to understand: the bullets under it become its page.' },
  { kind: 'note', label: 'Note', hint: 'Information to keep: the bullets under it become the note.' },
  { kind: 'concept_addition', label: 'Add to a concept', hint: "More about something you already have: added to that concept's page." },
  { kind: 'flowchart', label: 'Flowchart', hint: 'A process: each bullet under it becomes a step.' },
];

type Props = {
  name: string;
  guess: { kind: SendKind; conceptId?: number };
  concepts: Concept[];
  entries: KnowledgeEntry[];
  suggest?: () => Promise<PromoteSuggestion>;
  onSend: (request: Omit<PromoteRequest, 'block_id'>) => Promise<void>;
  onLater: () => void;
  onUnmark: () => void;
};

type Failure = { message: string; conceptId?: number };

/**
 * Asks what a special bullet is and where it goes, then sends it (and the bullets under it) into the file system.
 * The app's guesses come first: the kind from the bullet itself and the folder from where its cited concepts live.
 */
export function SendPopover({ name: initialName, guess, concepts, entries, suggest, onSend, onLater, onUnmark }: Props) {
  const [kind, setKind] = useState<SendKind>(guess.kind);
  const [name, setName] = useState(initialName);
  const [folderId, setFolderId] = useState<number | null>(null);
  const [suggested, setSuggested] = useState<string | null>(null);
  const [conceptId, setConceptId] = useState<number | null>(guess.conceptId ?? null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const similar = useMemo(() => (kind === 'concept' ? similarConcepts(concepts, name) : []), [concepts, kind, name]);

  useEffect(() => { first.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    suggest?.().then((result) => {
      if (!active) return;
      setFolderId(result.inbox ? null : result.folder_id);
      setSuggested(result.inbox ? null : result.folder_name);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [suggest]);

  async function send() {
    if (busy) return;
    if (kind === 'concept_addition' && conceptId === null) { setFailure({ message: 'Choose the concept to add this to.' }); return; }
    if (kind !== 'concept_addition' && !name.trim()) { setFailure({ message: 'Give it a name first.' }); return; }
    setBusy(true);
    setFailure(null);
    try {
      await onSend(kind === 'concept_addition' ? { kind, concept_id: conceptId } : { kind, name: name.trim(), folder_id: folderId });
    } catch (err) {
      const detail = (err as { detail?: { concept_id?: number } }).detail;
      setFailure({ message: err instanceof Error ? err.message : 'Could not send it', conceptId: detail?.concept_id });
      setBusy(false);
    }
  }

  function addTo(id: number) {
    setKind('concept_addition');
    setConceptId(id);
    setFailure(null);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onLater(); }
    if (event.key === 'Enter' && !(event.target as HTMLElement).closest('button')) { event.preventDefault(); void send(); }
  }

  return (
    <div className="note-send" role="dialog" aria-label="Send to your files" onKeyDown={keyDown} onMouseDown={(event) => event.stopPropagation()}>
      <p className="note-create-title">Send to your files</p>
      <div className="note-send-kinds" role="radiogroup" aria-label="What is it?">
        {KINDS.map((option) => (
          <label key={option.kind} className={kind === option.kind ? 'note-send-kind-active' : undefined} title={option.hint}>
            <input type="radio" name="send-kind" value={option.kind} checked={kind === option.kind} onChange={() => setKind(option.kind)} />
            {option.label}
          </label>
        ))}
      </div>
      <p className="note-send-hint">{KINDS.find((option) => option.kind === kind)?.hint}</p>
      {kind === 'concept_addition' ? (
        <label className="note-send-field">
          <span>Concept</span>
          <ConceptPicker concepts={concepts} value={conceptId} onChange={setConceptId} label="Concept to add to" placeholder="Search concepts…" />
        </label>
      ) : (
        <>
          <label className="note-send-field">
            <span>Name</span>
            <input ref={first} className="flow-input" aria-label="Name" value={name} maxLength={140} onChange={(event) => setName(event.target.value)} />
          </label>
          {similar.length > 0 && (
            <div className="note-create-similar">
              <span>Already have</span>
              {similar.map((concept) => <button key={concept.id} type="button" onClick={() => addTo(concept.id)}>Add to {concept.name}</button>)}
            </div>
          )}
          <label className="note-send-field">
            <span>Where</span>
            <FolderPicker entries={entries} value={folderId} onChange={setFolderId} />
          </label>
          {suggested && folderId !== null && <p className="note-send-hint">Suggested from the concepts it cites.</p>}
        </>
      )}
      {failure && (
        <p className="flow-error" role="alert">
          {failure.message}
          {failure.conceptId !== undefined && <button type="button" className="note-send-inline" onClick={() => addTo(failure.conceptId!)}>Add to it instead</button>}
        </p>
      )}
      <div className="note-create-actions">
        <button type="button" className="flow-btn flow-btn-danger" onClick={onUnmark}>Unmark</button>
        <button type="button" className="flow-btn" onClick={onLater}>Later</button>
        <button type="button" className="flow-btn flow-btn-primary" onClick={() => void send()} disabled={busy}>{busy ? 'Sending…' : 'Send'}</button>
      </div>
      <p className="note-create-hint">Enter sends · Esc decides later</p>
    </div>
  );
}
