import { useState } from 'react';

import { recallSetting, useRecallEnabled } from './recallSetting';
import { WorkspaceDialog } from './WorkspaceTools';

export function WorkspaceSettings({ onClose }: { onClose: () => void }) {
  const recallEnabled = useRecallEnabled();
  const [storageError, setStorageError] = useState(false);

  return <WorkspaceDialog title="Settings" onClose={onClose} className="workspace-settings-dialog">
    <div className="workspace-settings">
      <label className="workspace-setting">
        <input type="checkbox" role="switch" checked={recallEnabled} onChange={(event) => setStorageError(!recallSetting.set(event.target.checked))} />
        <span>
          <strong>Memory recall</strong>
          <small>Hide steps to test yourself, and get reminders for flowcharts you haven't looked at in a while. While this is on, the steps you open are logged on this computer.</small>
        </span>
      </label>
      {storageError && <p role="status">This browser could not save the setting. It will reset on your next visit.</p>}
    </div>
  </WorkspaceDialog>;
}
