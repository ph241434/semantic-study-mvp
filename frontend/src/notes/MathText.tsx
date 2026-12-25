import katex from 'katex';
import { memo, useMemo } from 'react';

/**
 * LaTeX rendered with KaTeX: inline for $…$, as a centred block for $$…$$. A formula KaTeX can't parse shows its
 * source in red instead of breaking the note. KaTeX escapes everything and keeps \href and friends off by default.
 */
export const MathText = memo(function MathText({ tex, display }: { tex: string; display: boolean }) {
  const html = useMemo(() => katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'htmlAndMathml' }), [tex, display]);
  return <span className={`note-math${display ? ' note-math-display' : ''}`} data-tex={tex} dangerouslySetInnerHTML={{ __html: html }} />;
});
