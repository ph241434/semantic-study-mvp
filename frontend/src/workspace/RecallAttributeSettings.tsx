import { ListChecks } from 'lucide-react';
import { useEffect, useState } from 'react';

import { api } from '../api/client';
import { attributeNames, attributesInUse } from '../notes/attributes';
import { recallAttributes, useRecallAttributes, useStartingAttributes } from './attributeSetting';
import { currentVaultId } from './vaultSetting';

/** Settings row, while recall is on: which of this notebook's attributes it asks about. Each tick saves at once. */
export function RecallAttributeSettings() {
  const chosen = useRecallAttributes();
  const starting = useStartingAttributes();
  const [used, setUsed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api.concepts({ pages: false }).then((concepts) => { if (active) setUsed(attributesInUse(concepts).map((item) => item.label)); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  // One chosen but no longer used anywhere stays in the list, so it can be unticked.
  const names = attributeNames([...starting, ...used, ...chosen], []);
  const has = (name: string) => chosen.some((item) => item.toLowerCase() === name.toLowerCase());

  async function toggle(name: string) {
    const before = chosen;
    const next = has(name) ? before.filter((item) => item.toLowerCase() !== name.toLowerCase()) : [...before, name];
    recallAttributes.set(next);
    setError(null);
    try {
      await api.setRecallAttributes(currentVaultId(), next);
    } catch (err) {
      recallAttributes.set(before);
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  }

  return (
    <div className="workspace-setting workspace-setting-static workspace-setting-attributes">
      <ListChecks size={18} className="workspace-setting-icon" aria-hidden="true" />
      <div className="workspace-setting-text" role="group" aria-labelledby="recall-attributes-name" aria-describedby="recall-attributes-hint">
        <strong id="recall-attributes-name">Ask about</strong>
        <small id="recall-attributes-hint">{names.length ? 'The attributes to test yourself on. Recall shows a concept with only their names, and you check each answer.' : 'Attributes you use on concepts are listed here, to choose which ones recall asks about.'}</small>
        {names.length > 0 && (
          <div className="recall-attributes">
            {names.map((name) => (
              <label key={name.toLowerCase()}><input type="checkbox" checked={has(name)} onChange={() => void toggle(name)} />{name}</label>
            ))}
          </div>
        )}
        {error && <p role="alert" className="flow-error">{error}</p>}
      </div>
    </div>
  );
}
