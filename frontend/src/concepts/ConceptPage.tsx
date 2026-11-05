import { BookOpen } from 'lucide-react';

import { ConceptMentionsList, type MentionHandlers } from '../flowchart/FlowInspector';
import type { NewConcept } from '../notes/ConceptDraft';
import { NoteEditor } from '../notes/NoteEditor';
import { OriginLine } from '../notes/OriginLine';
import type { Concept, NoteBlock, Relationship } from '../types';

type Props = {
  concept: Concept;
  concepts: Concept[];
  relationships: Relationship[];
  save: (blocks: NoteBlock[], group?: number) => Promise<unknown>;
  createConcept: (concept: NewConcept) => Promise<Concept>;
  onRename: (name: string) => Promise<void>;
  /** A chip inside the page: previews that concept. */
  onPreviewConcept: (conceptId: number) => void;
  onError: (message: string | null) => void;
  highlight?: { blockId: string; requestId: number };
} & MentionHandlers;

/**
 * A concept's own page, written like a journal note: its name, then its first line, which is its summary. A line
 * "/uses [[Priority queue]]" is a relationship and "/algorithm" says what kind of concept it is. Below what's written:
 * its kind and where it came from, what other concepts say about it, and every note, page and step that mentions it.
 */
export function ConceptPage({ concept, concepts, relationships, save, createConcept, onRename, onPreviewConcept, onError, highlight, onOpenNote, onOpenStep, onOpenConceptPage }: Props) {
  const nameOf = (id: number) => concepts.find((item) => item.id === id)?.name ?? `#${id}`;
  const incoming = relationships.filter((item) => item.target_concept_id === concept.id && item.source_concept_id !== concept.id);

  return (
    <div className="concept-page" data-testid="concept-page">
      <NoteEditor
        note={{ id: concept.id, name: concept.name, blocks: concept.blocks ?? [] }}
        concepts={concepts}
        save={save}
        createConcept={createConcept}
        titleLabel="Concept name"
        freeText
        placeholder="Its summary first. /uses [[…]] links another concept; /algorithm, /definition and so on say what kind it is."
        onRename={onRename}
        onOpenConcept={onPreviewConcept}
        onError={onError}
        highlight={highlight}
      >
        <div className="concept-page-sections">
          <p className="concept-page-meta">
            <span>{kindPhrase(concept.concept_type)}</span>
            {onOpenNote && <OriginLine kind="concept" itemId={concept.id} onOpen={onOpenNote} />}
            <span className="concept-page-hint">The first line is its summary · <code>/uses [[…]]</code> links a concept · <code>/algorithm</code> sets its kind</span>
          </p>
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

/** "An algorithm", "A definition": the kind, as it reads under the page. */
function kindPhrase(kind: string) {
  return `${/^[aeiou]/.test(kind) ? 'An' : 'A'} ${kind}`;
}
