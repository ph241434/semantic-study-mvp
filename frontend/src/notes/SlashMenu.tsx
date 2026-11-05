import { Fragment, useEffect, useRef } from 'react';

import type { LineCommand } from './sendLine';

const GROUPS: Record<LineCommand['does'], string> = { send: 'Send to Files', link: 'Link', flowchart: 'Flowchart', step: 'Step', relation: 'Relationship', kind: 'Kind' };

/**
 * The menu a "/" opens under the line: every command that matches what's typed, grouped, with what each does.
 * ↑↓ moves through it, Tab or Enter (or a click) runs the highlighted one, Esc closes it.
 */
export function SlashMenu({ options, active, onChoose, onActive }: { options: LineCommand[]; active: number; onChoose: (option: LineCommand) => void; onActive: (index: number) => void }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [active]);
  return (
    <ul ref={list} className="slash-menu" role="listbox" aria-label="Commands">
      {options.map((option, index) => (
        <Fragment key={`${option.does}-${option.command}`}>
          {(index === 0 || options[index - 1].does !== option.does) && <li role="presentation" className="slash-menu-group">{GROUPS[option.does]}</li>}
          <li
            role="option"
            aria-selected={index === active}
            className="slash-menu-item"
            onMouseDown={(event) => { event.preventDefault(); onChoose(option); }}
            onMouseEnter={() => onActive(index)}
          >
            <span className="slash-menu-command">/{option.command}</span>
            <span className="slash-menu-hint">{option.hint}</span>
          </li>
        </Fragment>
      ))}
    </ul>
  );
}
