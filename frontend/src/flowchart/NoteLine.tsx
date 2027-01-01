import { memo } from 'react';

import { MathText } from '../notes/MathText';
import { nameText } from '../notes/newConcept';
import { attributeLine, flowchartLine, segments } from '../notes/outline';
import type { Concept } from '../types';

/** A note's first line as one line of plain words for the Journal list: linked concepts by name, maths drawn. */
export const NoteLine = memo(function NoteLine({ text, concepts }: { text: string; concepts: ReadonlyMap<number, Concept> }) {
  if (!concepts.size && text.includes('[[c:')) return null; // the names aren't loaded yet
  const attribute = attributeLine(text);
  const words = flowchartLine(text) ?? (attribute ? `${attribute.label}: ${attribute.rest}` : nameText(text));
  return <>{segments(words, concepts).map((part, at) => (part.kind === 'math' ? <MathText key={at} tex={part.tex} display={false} /> : <span key={at}>{'text' in part ? part.text : part.name}</span>))}</>;
});
