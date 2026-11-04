import { BookOpen, FileText, Folder, Layers, NotebookText } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { WorkspaceDialog } from './WorkspaceTools';

export const HELP_STORAGE_KEY = 'semanticStudy.help';
type HelpPreferences = { seen: boolean; showOnStartup: boolean };

export function readHelpPreferences(): HelpPreferences {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(HELP_STORAGE_KEY) ?? 'null');
    if (saved && typeof saved === 'object' && 'seen' in saved && 'showOnStartup' in saved &&
      typeof saved.seen === 'boolean' && typeof saved.showOnStartup === 'boolean') return saved as HelpPreferences;
  } catch { /* A blocked or cleared browser store behaves like a first visit. */ }
  return { seen: false, showOnStartup: false };
}

export function shouldOpenHelp(): boolean {
  const preferences = readHelpPreferences();
  return !preferences.seen || preferences.showOnStartup;
}

export function WorkspaceHelp({ onClose }: { onClose: () => void }) {
  const [showOnStartup, setShowOnStartup] = useState(() => readHelpPreferences().showOnStartup);
  const [storageError, setStorageError] = useState(false);
  const introduction = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    try {
      localStorage.setItem(HELP_STORAGE_KEY, JSON.stringify({ seen: true, showOnStartup }));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [showOnStartup]);

  return <WorkspaceDialog title="Help" onClose={onClose} initialFocus={introduction} className="workspace-help-dialog">
    <div className="workspace-help">
      <section aria-labelledby="help-about">
        <h3 id="help-about">About the App</h3>
        <p ref={introduction} tabIndex={-1}>Organize study material visually, connect steps into flowcharts, and break complex steps into smaller diagrams. Link reusable concepts when the same idea appears in multiple places.</p>
      </section>
      <section aria-labelledby="help-files">
        <h3 id="help-files">Files and Diagrams</h3>
        <dl className="workspace-help-types">
          <div><dt><Folder size={17} aria-hidden="true" />Folder</dt><dd>Organizes flowcharts and concept files. It is not a diagram itself.<small>Example: Graph Algorithms</small></dd></div>
          <div><dt><FileText size={17} aria-hidden="true" />Flowchart</dt><dd>A diagram containing steps and directional arrows.<small>Example: How a shortest-path algorithm works</small></dd></div>
          <div><dt><Layers size={17} aria-hidden="true" />Detailed flowchart</dt><dd>A flowchart opened from a particular step to explain it more deeply. It is another flowchart, not a separate file format. The sidebar marks these as "detail."<small>Example: Open Update distance to see its internal process.</small></dd></div>
          <div><dt><NotebookText size={17} aria-hidden="true" />Note</dt><dd>An outline of nested bullets. Enter adds a bullet, Tab and Shift+Tab indent, Alt+Shift+Up or Down moves one, and the arrow beside a bullet folds its children. Type [[ and the rest of the closest concept name appears faded: Tab accepts it and the arrow keys cycle through other matches. **bold** and *italic* work too.<small>Example: Lecture notes on shortest paths</small></dd></div>
          <div><dt><BookOpen size={17} aria-hidden="true" />Concept file</dt><dd>A reusable idea with its own page. Cite one anywhere with [[name]]. A new name opens two faded bullets under the line, for what it is and what it connects to (like uses:: [[Heap]]); fill in either, Tab between them, and anything left blank disappears. On its page, the first bullet is its summary and bullets like uses:: [[Heap]] are its relationships. Steps and notes can link the same shared concept.<small>Example: Priority queue</small></dd></div>
        </dl>
        <p>Steps and arrows belong inside a flowchart; they are not separate sidebar files. A step can have its own name and explanation without linking to a concept.</p>
        <p className="workspace-help-example">A folder can contain your Shortest-path service flowchart. Its Run algorithm step can open a detailed flowchart, whose steps may link to concepts such as Priority queue.</p>
      </section>
      <section aria-labelledby="help-editing">
        <h3 id="help-editing">Editing and Recovery</h3>
        <ul>
          <li>Renaming a step changes its diagram label. Renaming a concept changes the shared name everywhere.</li>
          <li>Moving a concept file changes its folder location, not its relationships or linked steps.</li>
          <li>Trashing a concept hides it throughout the app until restored. Its linked steps remain in their diagrams.</li>
          <li>Trash keeps deleted items available for restoration. Undo and Redo cover supported workspace edits in the current browser session; reloading starts a new history.</li>
        </ul>
      </section>
      <section aria-labelledby="help-journal">
        <h3 id="help-journal">Journal</h3>
        <p>The sidebar has two file systems, switched at its top: <strong>Journal</strong>, your daily notes (named by date, like 1/1/2026) and general notes, filed by year and month; and <strong>Files</strong>, your folders, flowcharts and concepts. Opening something shows the one it lives in.</p>
        <p>The app opens on today's note. Write freely there or in a general note; nothing has to be filed. When something is worth keeping, make it a special bullet (type &gt;&gt; at the start, or click its dot). Once you move on, it asks what it is (a concept page, a note, an addition to a concept, or a flowchart) and where it goes, then moves it there and leaves a link in your journal.</p>
      </section>
      <section aria-labelledby="help-recall">
        <h3 id="help-recall">Memory Recall (optional)</h3>
        <p>Turn on Memory recall in Settings to test yourself. Recall hides the steps you have gone longest without seeing; recall each one, click it to check, and mark whether you knew it. Nothing is tracked for review until you add it: right-click a flowchart and choose Add to recall. Added flowcharts get a faint green, yellow or red tint in the sidebar by how badly they need revisiting, and Recall › Review list ranks them from most to least in need of review, even ones that are not due yet.</p>
      </section>
      <footer className="workspace-help-footer">
        <label><input type="checkbox" checked={showOnStartup} onChange={(event) => setShowOnStartup(event.target.checked)} />Show Help on startup</label>
        <button type="button" className="flow-btn flow-btn-primary" onClick={onClose}>Got it</button>
      </footer>
      {storageError && <p role="status">This browser could not save your preference. Help may appear again on your next visit.</p>}
    </div>
  </WorkspaceDialog>;
}
