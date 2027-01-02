import { BookOpen, Folder, Layers, NotebookText, Workflow } from 'lucide-react';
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
          <div><dt><Folder size={17} aria-hidden="true" />Folder</dt><dd>Organizes concept files. Files holds only concepts: notes stay in the Journal. It is not a diagram itself.<small>Example: Graph Algorithms</small></dd></div>
          <div><dt><Workflow size={17} aria-hidden="true" />Flowchart</dt><dd>A diagram of steps and arrows, written in a note or on a concept's page with /flowchart and drawn there. It's built from those lines, so you change it by changing them.<small>Example: How a shortest-path algorithm works, on the Dijkstra's Algorithm page</small></dd></div>
          <div><dt><Layers size={17} aria-hidden="true" />Detailed flowchart</dt><dd>A flowchart opened from a particular step to explain it more deeply: the lines indented under that step.<small>Example: Open Update distance to see its internal process.</small></dd></div>
          <div><dt><NotebookText size={17} aria-hidden="true" />Note</dt><dd>An outline of nested bullets. Enter adds a bullet, Tab indents, Shift+Tab or Backspace at the start unindents, Alt+Shift+Up or Down moves one. Type [[ and the rest of the closest concept name appears faded: Tab accepts it and the arrow keys cycle through other matches. $…$ writes maths.<small>Example: Lecture notes on shortest paths</small></dd></div>
          <div><dt><BookOpen size={17} aria-hidden="true" />Concept file</dt><dd>A reusable idea with its own page. Cite one anywhere with [[name]]. A new name opens the lines for writing it up. Only the name is needed: what a concept records is up to you. Its page is written like a journal note, and a line like /question: When does it fail? is an attribute, with any name you choose; one that links a concept, like /uses: [[Heap]], connects the two. Settings › Attributes holds the ones every new concept starts with. /flowchart Name starts a flowchart, in any note or on the page: its steps go on the lines under it, and it's drawn right there (Settings › Commands and shortcuts has the whole syntax). Flowcharts are reached through the note or page they're written in, not listed in Files. Steps and notes can link the same shared concept.<small>Example: Priority queue</small></dd></div>
        </dl>
        <p>Steps and arrows belong inside a flowchart, and a flowchart belongs to a concept page; none of them are separate sidebar files. A step can have its own name and explanation without linking to a concept.</p>
        <p className="workspace-help-example">The Shortest-path service page can hold its flowchart. Its Run algorithm step can open a detailed flowchart, whose steps may link to concepts such as Priority queue.</p>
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
        <p>The sidebar has two file systems, switched at its top: <strong>Journal</strong>, your daily and general notes, each named with the date and time it was started (like 1/1/2026 09:12) and listed under its date, newest first, as that time and its first line (or the name you give it); and <strong>Files</strong>, your folders of concepts. Click a folder and the list shows only what's in it; ‹ above goes back up. Opening something shows the one it lives in.</p>
        <p>Everything that belongs to a concept has the same quiet violet: links to concepts, the names of attributes, and a line down the side of one you're writing up. Rest the pointer on it to see what it is; click it for its card, which opens its page.</p>
        <p>The app opens on today's note; Alt+N (or + at the top of the sidebar) starts a new one. Write a note per subject rather than one for the whole day. Notes live in the Journal, by date; Files holds the concepts you pull out of them. Lines are plain text, "- " makes a bullet, Tab indents, and Backspace at the start of a line unindents it, then turns a bullet back into text.</p>
        <p>To keep something, start a line with a command. <strong>/new</strong> starts a concept: write its name, then fill in what you want to record: the attributes you chose in Settings, or any other you add on the + line. Tab goes to the next one, and any of them can stay blank. Press Create, or just move on; a link stays in your journal, and Ctrl+Z undoes it. Naming a concept that doesn't exist yet in [[ ]] opens the same lines. <strong>/add</strong> makes a + line that adds to an existing concept, whose name completes as you type: indent what belongs to it under the line, and it's sent when you move on.</p>
        <p>New concepts file themselves by what they connect to: their relationships and the concepts cited near them. When their connections only sit in the Inbox, they get a folder of their own, named after the most connected one. New arrivals show a green icon, and their folders a green number next to the flowcharts / concepts count, until you open them. In Files, Recent orders folders by what was added last; Manual keeps your order. Del moves what you're looking at to Trash, and Ctrl+Z brings it back. Trash, Help and every / command and shortcut are in Settings.</p>
      </section>
      <section aria-labelledby="help-recall">
        <h3 id="help-recall">Memory Recall (optional)</h3>
        <p>Turn on Memory recall in Settings, and under Ask about tick the attributes to test yourself on. The Recall button then tests a concept: its name and those attributes, with the answers left out. Say each one to yourself, press Check, and grade how it went: Again if you didn’t remember it, then Hard, Good or Easy. Each grade shows when the answer comes back: Again is the next day, and the easier it was, the longer the wait. Answering again before it’s due doesn’t lengthen the wait. Recall offers up to ten due concepts at a time, so days away don't pile up, and Test this concept, on a concept's page, asks about all of it.</p>
        <p>Flowcharts are tested by hiding the steps you have gone longest without seeing: recall each one, click it to check, and mark whether you knew it. To be told when one is due, open it full size and choose Recall › Add this flowchart to recall. Recall › Review list ranks the ones you added from most to least in need of review.</p>
        <p>Recall › Dashboard shows how your reviews of concepts have gone: what’s due, the grades you gave over the last 30 days, 3 months or year, which attributes you remember best, and every concept with the hardest first.</p>
      </section>
      <footer className="workspace-help-footer">
        <label><input type="checkbox" checked={showOnStartup} onChange={(event) => setShowOnStartup(event.target.checked)} />Show Help on startup</label>
        <button type="button" className="flow-btn flow-btn-primary" onClick={onClose}>Got it</button>
      </footer>
      {storageError && <p role="status">This browser could not save your preference. Help may appear again on your next visit.</p>}
    </div>
  </WorkspaceDialog>;
}
