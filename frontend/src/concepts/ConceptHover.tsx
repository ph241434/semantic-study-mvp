import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { MathText } from '../notes/MathText';
import { segments } from '../notes/outline';
import type { Concept, Relationship } from '../types';

/** How long the pointer rests on a concept before its info shows, so moving across a line doesn't flash it. */
export const HOVER_MS = 250;
const MAX_RELATIONS = 6;
const MAX_ATTRIBUTES = 5;

/**
 * Resting the pointer on a concept in the text (anything with data-concept) shows what's written about it: its first
 * line, its attributes and its relationships. It only shows: it goes away when the pointer leaves, and clicking the
 * concept opens its card.
 * except: a concept whose card is open already.
 */
export function ConceptHover({ concepts, relationships, except }: { concepts: Concept[]; relationships: Relationship[]; except: number | null }) {
  const [shown, setShown] = useState<{ id: number; anchor: DOMRect } | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let over: Element | null = null;
    let timer = 0;
    const hide = () => { window.clearTimeout(timer); over = null; setShown(null); };
    const enter = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-concept]') : null;
      if (target === over) return;
      hide();
      if (!target || event.pointerType === 'touch' || event.buttons) return;
      over = target;
      timer = window.setTimeout(() => { if (target.isConnected) setShown({ id: Number(target.dataset.concept), anchor: target.getBoundingClientRect() }); }, HOVER_MS);
    };
    document.addEventListener('pointerover', enter);
    document.documentElement.addEventListener('pointerleave', hide);
    document.addEventListener('pointerdown', hide);
    document.addEventListener('keydown', hide);
    document.addEventListener('scroll', hide, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerover', enter);
      document.documentElement.removeEventListener('pointerleave', hide);
      document.removeEventListener('pointerdown', hide);
      document.removeEventListener('keydown', hide);
      document.removeEventListener('scroll', hide, true);
    };
  }, []);

  const concept = shown && shown.id !== except ? concepts.find((item) => item.id === shown.id) : undefined;
  // Under the concept, or over it when there's no room below; always inside the window.
  useLayoutEffect(() => {
    if (!shown || !box.current) { setPlace(null); return; }
    const { width, height } = box.current.getBoundingClientRect();
    const { anchor } = shown;
    const below = anchor.bottom + 6;
    setPlace({
      left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)),
      top: below + height > window.innerHeight - 8 && anchor.top - height - 6 > 8 ? anchor.top - height - 6 : below,
    });
  }, [shown, concept]);
  if (!concept) return null;

  const byId = new Map(concepts.map((item) => [item.id, item]));
  const nameOf = (id: number) => byId.get(id)?.name ?? `#${id}`;
  const related = relationships.filter((item) => item.source_concept_id === concept.id || item.target_concept_id === concept.id);
  // One that only links concepts is among the relationships below.
  const attributes = (concept.attributes ?? []).filter((item) => item.value.replace(/\[\[[^[\]\n]+\]\]/g, '').replace(/[,;\s]/g, ''));
  // A page with no ordinary line is described by its first attribute, which is listed anyway.
  const plain = (text: string) => segments(text, byId).map((part) => (part.kind === 'math' ? part.tex : 'text' in part ? part.text : part.name)).join('').replace(/[\s*$]/g, '');
  const summary = attributes.some((item) => plain(item.value) === plain(concept.description)) ? '' : concept.description;
  const reads = (text: string) => segments(text, byId).map((part, at) => (part.kind === 'math' ? <MathText key={at} tex={part.tex} display={false} /> : <span key={at}>{'text' in part ? part.text : part.name}</span>));
  return (
    <div ref={box} className="concept-hover" role="tooltip" style={place ?? { left: 0, top: 0, visibility: 'hidden' }}>
      <p className="concept-hover-name">{concept.name}</p>
      {summary ? <p>{reads(summary)}</p> : !attributes.length && <p>Nothing written yet.</p>}
      {attributes.slice(0, MAX_ATTRIBUTES).map((item, at) => <p key={at}><span className="concept-hover-attribute">{item.label}</span> {reads(item.value)}</p>)}
      {related.length > 0 && (
        <ul>
          {related.slice(0, MAX_RELATIONS).map((item) => (
            <li key={item.id}>{nameOf(item.source_concept_id)} <em>{item.relationship_type.replace(/_/g, ' ').toLowerCase()}</em> {nameOf(item.target_concept_id)}</li>
          ))}
          {related.length > MAX_RELATIONS && <li>{related.length - MAX_RELATIONS} more</li>}
        </ul>
      )}
    </div>
  );
}
