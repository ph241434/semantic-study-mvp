import { BookOpen, ChevronDown, ChevronRight, Layers, NotebookText, Save, Trash2, Workflow, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { api } from '../api/client';
import { FlowchartBox } from '../concepts/FlowchartBox';
import { MathText } from '../notes/MathText';
import { segments } from '../notes/outline';
import type { Concept, ConceptMentions, FlowEdge, FlowEdgeType, FlowNode, FlowNodeType, Relationship } from '../types';
import { ConceptPicker, NodeTypeSelect } from './FlowForms';
import { FLOW_EDGE_TYPES, nodeVisual } from './flowStyles';

export type NodePatch = Partial<{ label: string; description: string; node_type: FlowNodeType; concept_id: number | null }>;
export type EdgePatch = Partial<{ edge_type: FlowEdgeType; label: string | null }>;

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="flow-icon-btn flow-inspector-close" onClick={onClose} title="Close" aria-label="Close inspector">
      <X size={16} />
    </button>
  );
}

type NodeProps = {
  node: FlowNode;
  concepts: Concept[];
  relationships: Relationship[];
  onSave: (nodeId: number, patch: NodePatch) => Promise<void>;
  onDelete: (nodeId: number) => Promise<void>;
  onOpenDetail: (node: FlowNode) => void;
  onClose: () => void;
  /** Shows the linked concept's preview card. */
  onPreviewConcept?: (conceptId: number) => void;
  /** Lets the concept picker create a concept that doesn't exist yet. */
  createConcept?: (name: string) => Promise<Concept>;
};

const STEP_MORE_KEY = 'semanticStudy.stepMore';
function readMore(): boolean {
  try { return localStorage.getItem(STEP_MORE_KEY) === 'open'; } catch { return false; }
}

/**
 * Small card for the selected step: its name and description, edited in place and saved when you leave the field.
 * A linked step also shows its concept. Everything else (type, linked concept, detail flowchart, relationships,
 * delete) is under More, so a one-off step stays a quick note on the canvas.
 */
export function NodeInspector({ node, concepts, relationships, onSave, onDelete, onOpenDetail, onClose, onPreviewConcept, createConcept }: NodeProps) {
  const [label, setLabel] = useState(node.label);
  const [description, setDescription] = useState(node.description);
  const [more, setMore] = useState(readMore);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setLabel(node.label); setDescription(node.description); }, [node.label, node.description]);

  const concept = concepts.find((item) => item.id === node.concept_id) ?? null;
  const semantic = node.concept_id
    ? relationships.filter((item) => item.source_concept_id === node.concept_id || item.target_concept_id === node.concept_id)
    : [];
  const nameOf = (id: number) => concepts.find((item) => item.id === id)?.name ?? `#${id}`;

  function toggleMore() {
    setMore((open) => {
      try { localStorage.setItem(STEP_MORE_KEY, open ? 'closed' : 'open'); } catch { /* Storage is optional. */ }
      return !open;
    });
  }

  async function commit(patch: NodePatch) {
    setSaving(true);
    setError(null);
    try {
      await onSave(node.id, patch);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  function commitLabel() {
    const next = label.trim();
    if (!next) { setLabel(node.label); return; }
    if (next !== node.label) void commit({ label: next });
  }

  return (
    <aside className="flow-inspector flow-inspector-compact" data-testid="flow-inspector" aria-label="Step inspector" aria-busy={saving}>
      <CloseButton onClose={onClose} />
      <p className="flow-inspector-kicker">{nodeVisual(node.node_type).label}</p>
      <input
        className="flow-step-name"
        aria-label="Step name"
        value={label}
        maxLength={140}
        onChange={(event) => setLabel(event.target.value)}
        onBlur={commitLabel}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === 'Escape') { setLabel(node.label); event.currentTarget.blur(); }
        }}
      />
      <textarea
        className="flow-step-description"
        aria-label="Step description"
        placeholder={concept?.description || 'Add a description'}
        rows={2}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        onBlur={() => { if (description !== node.description) void commit({ description }); }}
      />
      {concept && (
        <button type="button" className="flow-step-concept" onClick={() => onPreviewConcept?.(concept.id)} disabled={!onPreviewConcept}>
          <BookOpen size={13} aria-hidden="true" />
          <span><strong>{concept.name}</strong>{concept.description && <small>{concept.description}</small>}</span>
        </button>
      )}
      {node.child_flowchart_id !== null && !more && (
        <button type="button" className="flow-step-link" onClick={() => onOpenDetail(node)} disabled={node.child_flowchart_deleted}>
          <Layers size={13} /> {node.child_flowchart_deleted ? 'Detail flowchart in Trash' : `Open ${node.child_flowchart_name ?? 'detailed flowchart'}`}
        </button>
      )}
      {error && <p className="flow-error" role="alert">{error}</p>}

      <button type="button" className="flow-step-more" aria-expanded={more} onClick={toggleMore}>
        {more ? <ChevronDown size={14} /> : <ChevronRight size={14} />} More
      </button>
      {more && (
        <div className="flow-step-details">
          <NodeTypeSelect value={node.node_type} onChange={(nodeType) => void commit({ node_type: nodeType })} />
          <ConceptPicker
            concepts={concepts}
            value={node.concept_id}
            onChange={(conceptId) => { if (conceptId !== node.concept_id) void commit({ concept_id: conceptId }); }}
            onCreate={createConcept}
          />
          <button type="button" className="flow-btn flow-btn-wide" onClick={() => onOpenDetail(node)} disabled={node.child_flowchart_deleted}>
            <Layers size={15} /> {node.child_flowchart_deleted ? 'Detail flowchart unavailable' : node.child_flowchart_id !== null ? 'Open detailed flowchart' : 'Create detailed flowchart'}
          </button>
          {node.child_flowchart_deleted && <p className="flow-inspector-note">The detail flowchart is in Trash. Restore it to open it.</p>}
          {semantic.length > 0 && (
            <details className="flow-inspector-semantic">
              <summary>Semantic relationships ({semantic.length})</summary>
              <p className="flow-inspector-note">Saved for {concept?.name}; not drawn on the flowchart.</p>
              <ul>
                {semantic.map((item) => (
                  <li key={item.id}>
                    {nameOf(item.source_concept_id)} <span>{item.relationship_type.replace(/_/g, ' ')}</span> {nameOf(item.target_concept_id)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <button
            type="button"
            className="flow-btn flow-btn-danger"
            disabled={deleting}
            onClick={async () => {
              setDeleting(true);
              setError(null);
              try { await onDelete(node.id); }
              catch (err) { setError(err instanceof Error ? err.message : 'Could not delete'); }
              finally { setDeleting(false); }
            }}
          >
            <Trash2 size={15} /> Delete step
          </button>
        </div>
      )}
    </aside>
  );
}

type EdgeProps = {
  edge: FlowEdge;
  sourceLabel: string;
  targetLabel: string;
  onSave: (edgeId: number, patch: EdgePatch) => Promise<void>;
  onDelete: (edgeId: number) => Promise<void>;
  onClose: () => void;
};

export function EdgeInspector({ edge, sourceLabel, targetLabel, onSave, onDelete, onClose }: EdgeProps) {
  const [edgeType, setEdgeType] = useState<FlowEdgeType>(edge.edge_type);
  const [label, setLabel] = useState(edge.label ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setEdgeType(edge.edge_type); setLabel(edge.label ?? ''); }, [edge.edge_type, edge.label]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave(edge.id, { edge_type: edgeType, label: label.trim() || null });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside className="flow-inspector" data-testid="flow-inspector" aria-label="Connection inspector">
      <CloseButton onClose={onClose} />
      <p className="flow-inspector-kicker">Flow connection</p>
      <h2 className="flow-inspector-title">
        {sourceLabel} → {targetLabel}
      </h2>
      <form className="flow-form" onSubmit={submit}>
        <select aria-label="Edge type" className="flow-input" value={edgeType} onChange={(event) => setEdgeType(event.target.value as FlowEdgeType)}>
          {FLOW_EDGE_TYPES.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
        <input className="flow-input" aria-label="Edge label" placeholder="Label, e.g. YES" value={label} onChange={(event) => setLabel(event.target.value)} />
        {error && <p className="flow-error">{error}</p>}
        <div className="flow-row">
          <button type="submit" className="flow-btn" disabled={saving}>
            <Save size={15} /> Save
          </button>
          <button type="button" className="flow-btn flow-btn-danger" onClick={() => void onDelete(edge.id)}>
            <Trash2 size={15} /> Delete
          </button>
        </div>
      </form>
    </aside>
  );
}

export type MentionHandlers = {
  /** Opens a note at the bullet that links the concept. */
  onOpenNote?: (noteId: number, blockId: string) => void;
  /** Opens a flowchart with the step that uses the concept selected. */
  onOpenStep?: (flowchartId: number, nodeId: number) => void;
  /** Opens another concept's page (at the bullet that cites this one). */
  onOpenConceptPage?: (conceptId: number, blockId?: string) => void;
};

/** A concept's backlinks: every note bullet, concept page bullet and flowchart step that refers to it. */
const NO_CONCEPTS: ReadonlyMap<number, Concept> = new Map();

/** A mentioning line as it reads in the note: its $…$ maths typeset (inline, to keep the list compact). */
function MentionText({ text }: { text: string }) {
  return <>{segments(text, NO_CONCEPTS).map((segment, position) => (segment.kind === 'math' ? <MathText key={position} tex={segment.tex} display={false} /> : <span key={position}>{'text' in segment ? segment.text : segment.name}</span>))}</>;
}

/** A flowchart that cites the concept: where it's written, the /flowchart lines that build it, and its drawing. */
function FlowchartMention({ item, onOpen }: { item: NonNullable<ConceptMentions['flowcharts']>[number]; onOpen?: () => void }) {
  return (
    <li className="flow-mention-flowchart">
      <button type="button" onClick={onOpen} disabled={!onOpen}>
        <span><strong>{item.owner_name}</strong></span>
      </button>
      <pre className="flow-mention-formula">{item.lines.map(([depth, text]) => `${'    '.repeat(depth)}${text}`).join('\n')}</pre>
      <FlowchartBox flowchartId={item.flowchart_id} lineId={item.block_id} revision="mention" onEditLine={() => onOpen?.()} />
    </li>
  );
}

/** The lines written under a mentioning line, indented as they are in the note, so the mention reads in full. */
function MentionUnder({ lines }: { lines?: [number, string][] }) {
  if (!lines?.length) return null;
  return <>{lines.map(([depth, text], index) => <small key={index} className="flow-mention-under" style={{ paddingLeft: depth * 14 }}><MentionText text={text} /></small>)}</>;
}

export function ConceptMentionsList({ conceptId, onOpenNote, onOpenStep, onOpenConceptPage }: { conceptId: number } & MentionHandlers) {
  const [mentions, setMentions] = useState<ConceptMentions | null>(null);
  useEffect(() => {
    let active = true;
    setMentions(null);
    api.conceptMentions(conceptId).then((next) => { if (active) setMentions(next); }).catch(() => undefined);
    return () => { active = false; };
  }, [conceptId]);
  if (!mentions) return null;
  const pages = mentions.pages ?? [];
  const flowcharts = mentions.flowcharts ?? [];
  return (
    <section className="flow-mentions" aria-label="Mentioned in">
      <h3>Mentioned in</h3>
      {!mentions.notes.length && !mentions.steps.length && !pages.length && !flowcharts.length && <p className="flow-mentions-empty">Not linked from any note or step yet. Type [[ in a note to link it.</p>}
      {flowcharts.length > 0 && (
        <ul>
          {flowcharts.map((item) => (
            <FlowchartMention
              key={`${item.owner}-${item.owner_id}-${item.block_id}`}
              item={item}
              onOpen={item.owner === 'note' ? (onOpenNote ? () => onOpenNote(item.owner_id, item.block_id) : undefined) : (onOpenConceptPage ? () => onOpenConceptPage(item.owner_id, item.block_id) : undefined)}
            />
          ))}
        </ul>
      )}
      {mentions.notes.length > 0 && (
        <ul>
          {mentions.notes.map((item) => (
            <li key={`${item.note_id}-${item.block_id}`}>
              <button type="button" onClick={() => onOpenNote?.(item.note_id, item.block_id)} disabled={!onOpenNote}>
                <NotebookText size={13} aria-hidden="true" />
                <span><strong>{item.note_name}</strong><small><MentionText text={item.text} /></small><MentionUnder lines={item.under} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {pages.length > 0 && (
        <ul>
          {pages.map((item) => (
            <li key={`${item.concept_id}-${item.block_id}`}>
              <button type="button" onClick={() => onOpenConceptPage?.(item.concept_id, item.block_id)} disabled={!onOpenConceptPage}>
                <BookOpen size={13} aria-hidden="true" />
                <span><strong>{item.concept_name}</strong><small><MentionText text={item.text} /></small><MentionUnder lines={item.under} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {mentions.steps.length > 0 && (
        <ul>
          {mentions.steps.map((item) => (
            <li key={item.node_id}>
              <button type="button" onClick={() => onOpenStep?.(item.flowchart_id, item.node_id)} disabled={!onOpenStep}>
                <Workflow size={13} aria-hidden="true" />
                <span><strong>{item.label}</strong><small>Step in {item.flowchart_name}</small></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type ConceptCardProps = {
  concept: Concept;
  relationships: Relationship[];
  concepts: Concept[];
  onClose: () => void;
  /** Opens the concept's own page. */
  onOpenPage?: () => void;
} & MentionHandlers;

/**
 * A quick preview of a concept (e.g. from a chip in a note): its summary, relationships and backlinks, with a way
 * to open its full page. Previewing keeps your place in what you were writing.
 */
export function ConceptCard({ concept, relationships, concepts, onClose, onOpenPage, onOpenNote, onOpenStep, onOpenConceptPage }: ConceptCardProps) {
  const related = relationships.filter((item) => item.source_concept_id === concept.id || item.target_concept_id === concept.id);
  const nameOf = (id: number) => concepts.find((item) => item.id === id)?.name ?? `#${id}`;
  return (
    <aside className="flow-inspector" data-testid="flow-concept-card" aria-label="Concept">
      <CloseButton onClose={onClose} />
      <p className="flow-inspector-kicker">Concept · {concept.concept_type}</p>
      <h2 className="flow-inspector-title">{concept.name}</h2>
      <p className="flow-inspector-description">{concept.description || 'No description yet.'}</p>
      {onOpenPage && <button type="button" className="flow-btn flow-btn-wide" onClick={onOpenPage}><BookOpen size={15} /> Open concept page</button>}
      {related.length > 0 && (
        <ul className="flow-inspector-semantic-list">
          {related.map((item) => (
            <li key={item.id}>
              {nameOf(item.source_concept_id)} <span>{item.relationship_type.replace(/_/g, ' ')}</span> {nameOf(item.target_concept_id)}
            </li>
          ))}
        </ul>
      )}
      <ConceptMentionsList conceptId={concept.id} onOpenNote={onOpenNote} onOpenStep={onOpenStep} onOpenConceptPage={onOpenConceptPage} />
    </aside>
  );
}
