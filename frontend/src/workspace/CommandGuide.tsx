import type { ReactNode } from 'react';

import { LINK_COMMANDS, SEND_COMMANDS, STEP_COMMANDS } from '../notes/sendLine';
import { MOD, NEW_NOTE_SHORTCUT, SEARCH_SHORTCUT, SIDEBAR_SHORTCUT } from './shortcuts';
import { WorkspaceDialog } from './WorkspaceTools';

type Row = [keys: ReactNode, does: ReactNode];

function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="command-guide-rows">
      {rows.map(([keys, does], index) => <div key={index}><dt>{keys}</dt><dd>{does}</dd></div>)}
    </dl>
  );
}

const keys = (...names: string[]) => <>{names.map((name, index) => <kbd key={index}>{name}</kbd>)}</>;
const commands = (list: { command: string }[]) => <span className="command-guide-list">{list.map((item) => <code key={item.command}>/{item.command}</code>)}</span>;

/** Every "/" command and keyboard shortcut in one place, opened from Settings. */
export function CommandGuide({ onClose }: { onClose: () => void }) {
  return <WorkspaceDialog title="Commands and shortcuts" onClose={onClose} className="workspace-help-dialog">
    <div className="command-guide">
      <section aria-labelledby="guide-slash">
        <h3 id="guide-slash">Slash commands</h3>
        <p>Type <kbd>/</kbd> at the start of a line and a menu opens: keep typing to narrow it, <kbd>↑</kbd><kbd>↓</kbd> to choose, <kbd>Tab</kbd> or <kbd>Enter</kbd> to run it, <kbd>Esc</kbd> to close it.</p>
        <Rows rows={[
          ...SEND_COMMANDS.map((item): Row => [<code>/{item.command}</code>, item.command === 'new'
            ? <>In the journal: a ◇ line. Only a name is needed. <kbd>Tab</kbd> goes through the attributes you chose in Settings, a <strong>+</strong> line to add any other by name, and notes; leave any of them blank. Next to <strong>Create</strong> is the folder it goes in, chosen for you unless you write another. While you're elsewhere it shows only what's filled in; click it to go on writing. Naming a new concept in <code>[[ ]]</code> opens the same lines.</>
            : <>In the journal: a + line. Write an existing concept's name (it completes as you type); the lines indented under it are added to its page.</>]),
          [commands(LINK_COMMANDS), <>Links a concept: puts <code>[[</code> where you are and completes the name as you type. Works after a space anywhere in a line, too.</>],
          [<code>/question: …</code>, <>An attribute: any name you like, a colon, and what you want to record (<code>/exam: likely</code>, <code>/why it matters: …</code>). The menu offers the ones you've used and makes new ones as you type them. <code>[[ ]]</code> in one connects the two concepts under that name, like <code>/uses: [[Heap]]</code>. <strong>Settings › Attributes</strong> holds the ones every new concept starts with.</>],
        ]} />
        <p>A ◇ concept is created with <strong>Create</strong>, <kbd>{MOD}</kbd><kbd>Enter</kbd>, or by moving on to another line; a + line is sent when you move on from it. <strong>Cancel</strong> turns a ◇ back into ordinary lines. A link to what it made stays in the journal, and <kbd>{MOD}</kbd><kbd>Z</kbd> undoes it.</p>
      </section>
      <section aria-labelledby="guide-flowcharts-text">
        <h3 id="guide-flowcharts-text">Flowcharts, written as text</h3>
        <p>A flowchart is written in a note or on a concept page, and lives there. Write <code>/flowchart Name</code>, then its steps on the lines indented under it, top to bottom; it's drawn in a box under the line, and a concept it links lists it under Mentioned in. Click a step in the drawing to edit its line; Open shows it full size (and recall works there).</p>
        <pre className="command-guide-example">{`/flowchart Binary search
    Set low and high to the ends -> Look at the middle
    Is it the target?
        yes -> Found it
        no -> Target smaller?
            yes -> Move high below the middle -> back to middle
            no -> Move low above the middle -> back to middle`}</pre>
        <Rows rows={[
          [<code>A -&gt; B</code>, 'Steps run top to bottom, and -> chains them on one line. The first step is the start; a step nothing leaves is an end.'],
          [<code>Step?</code>, 'Ending in a question mark: a question. Its branches go on the lines indented under it.'],
          [<code>yes -&gt; Step</code>, <>A branch: a label, then the steps it leads to. <code>yes</code>, <code>no</code>, <code>success</code>, <code>failure</code> and <code>retry</code> colour the arrow; <code>FAIL (failure) -&gt; Step</code> gives a label and a kind. A branch can branch again, indented under it.</>],
          [<code>back to words</code>, 'Points back at an earlier step: a few words of its name are enough. One that finds no step gets a wavy underline.'],
          [<code>-&gt; Step</code>, 'Under any step: an arrow from it instead of the arrow to the next line. A step written exactly like another is that step, so paths join.'],
          [commands(STEP_COMMANDS.filter((item) => item.command !== 'stop')), 'At the start of a step: its kind (input/output, data, an outside system…).'],
          [<code>/stop</code>, 'Under a step: no arrow out of it.'],
          ['Lines under a step', 'Under a step that is not a question: a more detailed flowchart, opened from that step, written the same way.'],
          [<><code>Step — why</code> <code>[[Concept]]</code></>, <>A step's explanation, and a concept it links (<code>Step · [[Concept]]</code> links it without the name in the step).</>],
          [keys('Enter'), 'At the end of a question (or of the /flowchart line): the next line starts one level in. Arrows show as →, and indent guides mark the levels.'],
        ]} />
      </section>
      <section aria-labelledby="guide-writing">
        <h3 id="guide-writing">Writing</h3>
        <Rows rows={[
          [<code>- </code>, 'At the start of a line: makes it a bullet.'],
          [keys('Enter'), 'A new line. On an empty bullet, steps back out to plain text.'],
          [keys('Tab'), 'Indents the line (or accepts a faded suggestion).'],
          [<>{keys('Shift', 'Tab')}</>, 'Unindents the line.'],
          [keys('Backspace'), 'At the start of a line: unindents it, then turns a bullet (or a ◇ / + line) back into text.'],
          [<>{keys('Alt', 'Shift', '↑')} {keys('↓')}</>, 'Moves the line up or down.'],
          [<>{keys('↑')} {keys('↓')}</>, 'At the first or last row of a line: moves to the line above or below.'],
          [<code>[[</code>, <>Links a concept: the rest of the closest name appears faded, <kbd>Tab</kbd> accepts it and <kbd>↑</kbd><kbd>↓</kbd> cycle through other matches. A new name offers to create the concept.</>],
          [<code>$…$</code>, <>Maths in a line, like <code>$O(n \log n)$</code>; <code>$$…$$</code> sets it on a line of its own.</>],
          [keys('Esc'), 'Stops editing the line (or closes a menu).'],
          [keys('Enter'), 'On a line you are not editing: starts editing it.'],
        ]} />
      </section>
      <section aria-labelledby="guide-workspace">
        <h3 id="guide-workspace">Anywhere</h3>
        <Rows rows={[
          [<kbd>{SEARCH_SHORTCUT}</kbd>, 'Search everything.'],
          [<kbd>{NEW_NOTE_SHORTCUT}</kbd>, 'A new general note in the journal.'],
          [<kbd>{SIDEBAR_SHORTCUT}</kbd>, 'Hides the sidebar, or brings it back.'],
          [<>{keys(MOD, 'Z')}</>, 'Undo.'],
          [<>{keys(MOD, 'Y')} or {keys(MOD, 'Shift', 'Z')}</>, 'Redo.'],
          [keys('Delete'), 'Moves what you are looking at to Trash.'],
        ]} />
      </section>
      <section aria-labelledby="guide-recall">
        <h3 id="guide-recall">Recall</h3>
        <p>While Memory recall is on in Settings, the Recall button is at the top of every page.</p>
        <Rows rows={[
          [keys('Enter'), 'Checks the next answer, then grades it Good, and so on to the end.'],
          [<>{keys('1')} {keys('2')} {keys('3')} {keys('4')}</>, 'Grades a checked answer Again, Hard, Good or Easy.'],
          [<>{keys('←')} {keys('→')}</>, 'On the dashboard’s chart, goes through its days or weeks.'],
        ]} />
      </section>
      <section aria-labelledby="guide-sidebar">
        <h3 id="guide-sidebar">Sidebar</h3>
        <Rows rows={[
          [<>{keys('↑')} {keys('↓')}</>, 'Moves through the list.'],
          ['Click a folder', 'Opens it: the list shows only what is in it. ‹ above goes back up, and clicking Files goes to the top.'],
          [<>{keys('→')} {keys('←')}</>, 'Opens a folder, or goes back up.'],
          [<>{keys('Home')} {keys('End')}</>, 'The first or last item.'],
          [keys('Enter'), 'Opens it.'],
          [keys('F2'), 'Renames it.'],
          [<>{keys('Shift', 'F10')}</>, 'Its menu (or right-click).'],
          ['Letters', 'Jumps to the next item starting with them.'],
        ]} />
      </section>
      <section aria-labelledby="guide-flowcharts">
        <h3 id="guide-flowcharts">Flowcharts</h3>
        <Rows rows={[
          [<>{keys(MOD, '+')} {keys(MOD, '−')}</>, 'Zooms in or out.'],
          [<>{keys(MOD, '0')}</>, 'Fits the whole flowchart.'],
          [keys('Enter'), 'Selects the step or arrow you are on.'],
          [<>{keys('←')} {keys('→')} {keys('↑')} {keys('↓')}</>, <>Moves the selected step; with <kbd>Shift</kbd>, further.</>],
        ]} />
      </section>
    </div>
  </WorkspaceDialog>;
}
