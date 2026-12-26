import { Brain, ChevronRight, CircleHelp, Keyboard, Sun, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { AttributeSettings } from './AttributeSettings';
import { RecallAttributeSettings } from './RecallAttributeSettings';
import { recallSetting, useRecallEnabled } from './recallSetting';
import { themeSetting, useTheme } from './themeSetting';
import { NotebookSettings } from './VaultSwitcher';
import { WorkspaceDialog } from './WorkspaceTools';

export function WorkspaceSettings({ onClose, onTrash, onHelp, onCommands }: { onClose: () => void; onTrash?: () => void; onHelp?: () => void; onCommands?: () => void }) {
  const recallEnabled = useRecallEnabled();
  const theme = useTheme();
  const [storageError, setStorageError] = useState(false);

  // Every option is one row: icon, name and what it does, and its control on the right.
  return <WorkspaceDialog title="Settings" onClose={onClose} className="workspace-settings-dialog">
    <div className="workspace-settings">
      <label className="workspace-setting">
        <Sun size={18} className="workspace-setting-icon" aria-hidden="true" />
        <span className="workspace-setting-text">
          <strong>Light version</strong>
          <small>Dark text on a white page. Off is the dark version.</small>
        </span>
        <input type="checkbox" role="switch" checked={theme === 'light'} onChange={(event) => setStorageError(!themeSetting.set(event.target.checked ? 'light' : 'dark'))} />
      </label>
      <label className="workspace-setting">
        <Brain size={18} className="workspace-setting-icon" aria-hidden="true" />
        <span className="workspace-setting-text">
          <strong>Memory recall</strong>
          <small>Test yourself on concepts and flowcharts, and see which are due. While this is on, your answers and the steps you open are kept on this computer.</small>
        </span>
        <input type="checkbox" role="switch" checked={recallEnabled} onChange={(event) => setStorageError(!recallSetting.set(event.target.checked))} />
      </label>
      {recallEnabled && <RecallAttributeSettings />}
      {storageError && <p role="status">This browser could not save the setting. It will reset on your next visit.</p>}
      <AttributeSettings />
      <NotebookSettings />
      {onTrash && (
        <button type="button" className="workspace-setting" onClick={onTrash} aria-label="Open Trash">
          <Trash2 size={18} className="workspace-setting-icon" aria-hidden="true" />
          <span className="workspace-setting-text">
            <strong>Trash</strong>
            <small>Everything you deleted, ready to restore.</small>
          </span>
          <ChevronRight size={16} className="workspace-setting-go" aria-hidden="true" />
        </button>
      )}
      {onCommands && (
        <button type="button" className="workspace-setting" onClick={onCommands} aria-label="Commands and shortcuts">
          <Keyboard size={18} className="workspace-setting-icon" aria-hidden="true" />
          <span className="workspace-setting-text">
            <strong>Commands and shortcuts</strong>
            <small>Every / command, and the keys for writing, the sidebar and flowcharts.</small>
          </span>
          <ChevronRight size={16} className="workspace-setting-go" aria-hidden="true" />
        </button>
      )}
      {onHelp && (
        <button type="button" className="workspace-setting" onClick={onHelp} aria-label="Help">
          <CircleHelp size={18} className="workspace-setting-icon" aria-hidden="true" />
          <span className="workspace-setting-text">
            <strong>Help</strong>
            <small>How the journal, files, concepts and flowcharts fit together.</small>
          </span>
          <ChevronRight size={16} className="workspace-setting-go" aria-hidden="true" />
        </button>
      )}
    </div>
  </WorkspaceDialog>;
}
