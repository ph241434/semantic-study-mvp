import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { ConceptPicker } from '../flowchart/FlowForms';
import type { Concept, ConceptType } from '../types';
import { CONCEPT_TYPES, similarConcepts } from './outline';

export type NewConcept = {
  name: string;
  concept_type: ConceptType;
  description: string;
  relation: { type: string; target_id: number } | null;
};

type Props = {
  name: string;
  concepts: Concept[];
  onCreate: (concept: NewConcept) => Promise<void>;
  /** Link an existing concept instead (from "Did you mean"). */
  onPick: (concept: Concept) => void;
  onCancel: () => void;
};

/**
 * Shown when a [[name]] that isn't a concept yet is cited. Everything but the name is optional: Enter creates the
 * concept straight away, and the details can be written on its page later. Close matches come first so that citing
 * an existing concept is always the easiest option.
 */
export function CreateConceptPopover({ name, concepts, onCreate, onPick, onCancel }: Props) {
  const [type, setType] = useState<ConceptType>('concept');
  const [description, setDescription] = useState('');
  const [relationType, setRelationType] = useState('');
  const [targetId, setTargetId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstMatch = useRef<HTMLButtonElement>(null);
  const typeSelect = useRef<HTMLSelectElement>(null);
  const similar = useMemo(() => similarConcepts(concepts, name), [concepts, name]);

  useEffect(() => { (firstMatch.current ?? typeSelect.current)?.focus(); }, []);

  async function create() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate({
        name: name.trim(),
        concept_type: type,
        description: description.trim(),
        relation: targetId !== null ? { type: relationType.trim() || 'related to', target_id: targetId } : null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the concept');
      setBusy(false);
    }
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); }
    if (event.key === 'Enter' && !(event.target as HTMLElement).closest('button')) { event.preventDefault(); void create(); }
  }

  return (
    <div className="note-create-concept" role="dialog" aria-label={`New concept: ${name}`} onKeyDown={keyDown} onMouseDown={(event) => event.stopPropagation()}>
      <p className="note-create-title">New concept: <strong>{name}</strong></p>
      {similar.length > 0 && (
        <div className="note-create-similar">
          <span>Did you mean</span>
          {similar.map((concept, index) => (
            <button key={concept.id} type="button" ref={index === 0 ? firstMatch : undefined} onClick={() => onPick(concept)}>{concept.name}</button>
          ))}
        </div>
      )}
      <label>
        <span>Type</span>
        <select ref={typeSelect} value={type} onChange={(event) => setType(event.target.value as ConceptType)} aria-label="Concept type">
          {CONCEPT_TYPES.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
      <label>
        <span>In one line</span>
        <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Optional" aria-label="In one line" maxLength={500} />
      </label>
      <div className="note-create-relation">
        <span>Relates to</span>
        <input value={relationType} onChange={(event) => setRelationType(event.target.value)} placeholder="uses" aria-label="Relationship" maxLength={60} />
        <ConceptPicker concepts={concepts} value={targetId} onChange={setTargetId} label="Related concept" placeholder="Search concepts…" />
      </div>
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="note-create-actions">
        <button type="button" className="flow-btn" onClick={onCancel}>Keep as text</button>
        <button type="button" className="flow-btn flow-btn-primary" onClick={() => void create()} disabled={busy}>{busy ? 'Creating…' : 'Create concept'}</button>
      </div>
      <p className="note-create-hint">Enter creates it · Esc keeps it as plain text</p>
    </div>
  );
}
