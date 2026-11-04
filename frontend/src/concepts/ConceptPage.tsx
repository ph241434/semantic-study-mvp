import { BookOpen } from 'lucide-react';

import { ConceptMentionsList, type MentionHandlers } from '../flowchart/FlowInspector';
import type { NewConcept } from '../notes/CreateConceptPopover';
import { NoteEditor } from '../notes/NoteEditor';
import { OriginLine } from '../notes/OriginLine';
import { CONCEPT_TYPES } from '../notes/outline';
import type { Concept, ConceptType, NoteBlock, Relationship } from '../types';

type Props = {
  concept: Concept;
  concepts: Concept[];
  relationships: Relationship[];
  save: (blocks: NoteBlock[], group?: number) => Promise<unknown>;
  createConcept: (concept: NewConcept) => Promise<Concept>;
  onRename: (name: string) => Promise<void>;
  onChangeType: (conceptType: ConceptType) => Promise<void>;
  /** A chip inside the page: previews that concept. */
  onPreviewConcept: (conceptId: number) => void;
  onError: (message: string | null) => void;
  highlight?: { blockId: string; requestId: number };
} & MentionHandlers;

/**
 * A concept's own page. It is written like any note: its first bullet is its description, and bullets such as
 * "uses:: [[Priority queue]]" are its relationships. Below the outline: what other concepts say about it, and every
 * note, page and step that mentions it.
 */
export function ConceptPage({ concept, concepts, relationships, save, createConcept, onRename, onChangeType, onPreviewConcept, onError, highlight, onOpenNote, onOpenStep, onOpenConceptPage }: Props) {
  const nameOf = (id: number) => concepts.find((item) => item.id === id)?.name ?? `#${id}`;
  const incoming = relationships.filter((item) => item.target_concept_id === concept.id && item.source_concept_id !== concept.id);

  const header = (
    <div className="concept-page-header">
      <BookOpen size={15} aria-hidden="true" />
      <span>Concept</span>
      <select
        aria-label="Concept type"
        value={concept.concept_type}
        onChange={(event) => void onChangeType(event.target.value as ConceptType).catch((err) => onError(err instanceof Error ? err.message : 'Could not change the type'))}
      >
        {CONCEPT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
      </select>
      <span className="concept-page-hint">First bullet is the summary · write <code>uses:: [[…]]</code> for a relationship</span>
      {onOpenNote && <OriginLine kind="concept" itemId={concept.id} onOpen={onOpenNote} />}
    </div>
  );

  return (
    <div className="concept-page" data-testid="concept-page">
      <NoteEditor
        note={{ id: concept.id, name: concept.name, blocks: concept.blocks ?? [] }}
        concepts={concepts}
        save={save}
        createConcept={createConcept}
        titleLabel="Concept name"
        header={header}
        onRename={onRename}
        onOpenConcept={onPreviewConcept}
        onError={onError}
        highlight={highlight}
      >
        <div className="concept-page-sections">
          {incoming.length > 0 && (
            <section className="flow-mentions" aria-label="Related from other concepts">
              <h3>Related from other concepts</h3>
              <ul>
                {incoming.map((item) => (
                  <li key={item.id}>
                    <button type="button" onClick={() => onOpenConceptPage?.(item.source_concept_id)}>
                      <BookOpen size={13} aria-hidden="true" />
                      <span><strong>{nameOf(item.source_concept_id)} <em>{item.relationship_type.replace(/_/g, ' ').toLowerCase()}</em> {concept.name}</strong>{item.description && <small>{item.description}</small>}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <ConceptMentionsList conceptId={concept.id} onOpenNote={onOpenNote} onOpenStep={onOpenStep} onOpenConceptPage={onOpenConceptPage} />
        </div>
      </NoteEditor>
    </div>
  );
}
