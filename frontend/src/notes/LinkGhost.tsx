import { completionSuffix, type LinkOption } from './outline';

type Props = {
  /** The text being edited and the caret, just after the typed name. */
  value: string;
  caret: number;
  query: string;
  options: LinkOption[];
  active: number;
  onAccept: () => void;
};

/**
 * The [[ completion, drawn like a code editor's: the rest of the suggested name appears faded after the caret, and
 * a small hint under the line says how many other suggestions ↑/↓ cycles through. Tab or Enter (or a click on the
 * hint) accepts. A match that doesn't start with what was typed is named in the hint instead.
 */
export function LinkGhost({ value, caret, query, options, active, onAccept }: Props) {
  const option = options[active] ?? options[0];
  if (!option) return null;
  const suffix = completionSuffix(option, query);
  // Faded text can only follow the caret when nothing else does; otherwise it would cover the rest of the line.
  const inline = suffix !== null && !value.slice(caret).trim();
  const label = option.kind === 'concept' ? option.concept.name : `New concept "${option.name}"`;
  return (
    <>
      {inline && (
        <div className="note-ghost" aria-hidden="true">
          <span className="note-ghost-typed">{value.slice(0, caret)}</span>
          <span className="note-ghost-text">{suffix}</span>
        </div>
      )}
      <button
        type="button"
        tabIndex={-1}
        className="note-ghost-hint"
        aria-label={`Accept suggestion: ${label}`}
        onMouseDown={(event) => { event.preventDefault(); onAccept(); }}
      >
        {option.kind === 'create' ? <span className="note-ghost-name">new concept</span>
          : !inline && <span className="note-ghost-name">→ {option.concept.name}</span>}
        {options.length > 1 && <span>{active + 1} of {options.length} · ↑↓</span>}
        <kbd>Tab</kbd>
      </button>
      <span className="sr-only" role="status">{`Suggestion: ${label}, ${active + 1} of ${options.length}`}</span>
    </>
  );
}

/**
 * Any faded completion right after the caret (a /command, " concept{…}", a folder, a concept name), with a short hint
 * under the line. Tab (or a click on the hint) accepts it. Shown only when nothing follows the caret.
 */
export function FadedSuffix({ value, caret, suffix, hint, onAccept }: { value: string; caret: number; suffix: string; hint: string; onAccept: () => void }) {
  if (value.slice(caret).trim()) return null;
  return (
    <>
      {suffix && (
        <div className="note-ghost" aria-hidden="true">
          <span className="note-ghost-typed">{value.slice(0, caret)}</span>
          <span className="note-ghost-text">{suffix}</span>
        </div>
      )}
      <button type="button" tabIndex={-1} className="note-ghost-hint" aria-label={`Accept: ${hint}`} onMouseDown={(event) => { event.preventDefault(); onAccept(); }}>
        <span className="note-ghost-name">{hint}</span>
        <kbd>Tab</kbd>
      </button>
      <span className="sr-only" role="status">{`${suffix ? `${value}${suffix}. ` : ''}${hint}. Tab accepts.`}</span>
    </>
  );
}
