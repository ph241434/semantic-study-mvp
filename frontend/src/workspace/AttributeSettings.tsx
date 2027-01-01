import { Tags } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { api } from '../api/client';
import { attributeName, attributesInUse } from '../notes/attributes';
import { startingAttributes, useStartingAttributes } from './attributeSetting';
import { currentVaultId } from './vaultSetting';

/** The names on the lines, each once, as they are saved. bad: the first line that can't be one. */
function read(text: string): { names: string[]; bad: string | null } {
  const names = new Map<string, string>();
  let bad: string | null = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const name = attributeName(line);
    if (!name) bad ??= line.trim();
    else if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return { names: [...names.values()], bad };
}

/** Settings row: what every new concept in this notebook starts with, one name per line. It saves when you leave it. */
export function AttributeSettings() {
  const saved = useStartingAttributes();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [others, setOthers] = useState<string[]>([]);
  const shown = text ?? saved.join('\n');

  useEffect(() => {
    let active = true;
    void api.concepts({ pages: false }).then((concepts) => { if (active) setOthers(attributesInUse(concepts).map((item) => item.label)); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  async function save() {
    if (text === null) return;
    const { names, bad } = read(text);
    if (bad) { setError(`“${bad}” can't be an attribute: start with a letter, then letters, numbers, spaces, - ' or ?`); return; }
    setError(null);
    if (names.join('\n') === saved.join('\n')) { setText(null); return; }
    try {
      await api.setAttributes(currentVaultId(), names);
      startingAttributes.set(names);
      setText(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  }
  // Closing Settings with Esc leaves the box without a blur: what was typed is saved then too.
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => () => { void latest.current(); }, []);

  const typed = new Set(read(shown).names.map((name) => name.toLowerCase()));
  const rest = others.filter((name) => !typed.has(name.toLowerCase()));
  return (
    <div className="workspace-setting workspace-setting-static workspace-setting-attributes">
      <Tags size={18} className="workspace-setting-icon" aria-hidden="true" />
      <div className="workspace-setting-text">
        <strong>Attributes</strong>
        <small id="attributes-hint">What you want to record about every new concept, one per line. The names are yours; leave it empty to start from just a name.</small>
        <textarea
          className="flow-input"
          aria-label="Attributes"
          aria-describedby="attributes-hint"
          rows={Math.max(3, shown.split('\n').length)}
          value={shown}
          onChange={(event) => { setText(event.target.value); setError(null); }}
          onBlur={() => void save()}
        />
        {error && <p role="alert" className="flow-error">{error}</p>}
        {rest.length > 0 && <small>Also used in this notebook: {rest.slice(0, 12).join(', ')}{rest.length > 12 ? '…' : ''}</small>}
      </div>
    </div>
  );
}
