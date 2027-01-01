import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from './api/client';
import { createViewStateStore } from './flowchart/viewStateStore';
import { FlowchartPage } from './pages/FlowchartPage';
import { GraphPage } from './pages/GraphPage';
import { KnowledgePage } from './pages/KnowledgePage';
import type { FilesystemBreadcrumbSegment, KnowledgeEntry, TrailEntry, WorkspaceSearchResult } from './types';
import { subscribeWorkspaceChanges } from './workspace/history';
import { WorkspaceSearch, WorkspaceToolbar, WorkspaceTrash } from './workspace/WorkspaceTools';
import { shouldOpenHelp, WorkspaceHelp } from './workspace/WorkspaceHelp';
import { WorkspaceSettings } from './workspace/WorkspaceSettings';
import { CommandGuide } from './workspace/CommandGuide';

type Screen =
  | { mode: 'flowchart' }
  | { mode: 'filesystem'; folderId: number | null }
  | { mode: 'graph'; originFolderId: number | null; trail: TrailEntry[] };

// Legacy screens remain available to existing search results and navigation history.
const INITIAL_SCREEN: Screen = { mode: 'flowchart' };

function App() {
  const [entries, setEntries] = useState<KnowledgeEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [screen, setScreen] = useState<Screen>(INITIAL_SCREEN);
  const [dialog, setDialog] = useState<'search' | 'trash' | 'help' | 'settings' | 'commands' | null>(() => shouldOpenHelp() ? 'help' : null);
  const [searchTarget, setSearchTarget] = useState<{ flowchartId?: number; nodeId?: number; folderId?: number; noteId?: number; conceptId?: number; requestId: number }>();
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  // Kept here so each flowchart's positions / pan / zoom survive leaving and returning to the workspace.
  const viewStates = useRef(createViewStateStore()).current;

  useEffect(() => {
    let active = true;
    api
      .knowledge()
      .then((response) => {
        if (active) setEntries(response);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Could not reach the local API');
      });
    return () => {
      active = false;
    };
  }, [connectionAttempt]);

  useEffect(() => {
    let active = true;
    let revision = 0;
    const unsubscribe = subscribeWorkspaceChanges((change) => {
      if (change.notice) setWorkspaceNotice(change.notice);
      else if (change.replay) setWorkspaceNotice(null); // what it said may just have been undone
      for (const id of change.changes.diagram_ids) {
        if (change.context?.flowchartId === id && change.context.view) viewStates.save(id, change.context.view);
        else viewStates.clear(id);
      }
      if (!change.changes.entries) return;
      const current = ++revision;
      void api.knowledge().then((next) => { if (active && current === revision) setEntries(next); }).catch((err) => { if (active) setWorkspaceNotice(err.message); });
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    window.history.replaceState(INITIAL_SCREEN, '');
  }, []);

  useEffect(() => {
    function onPopState(event: PopStateEvent) {
      const state = event.state as Screen | null;
      if (state) setScreen(state);
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const entriesById = useMemo(() => new Map((entries ?? []).map((entry) => [entry.id, entry])), [entries]);

  const linkedConceptIds = useMemo(() => {
    const ids = new Set<number>();
    (entries ?? []).forEach((entry) => {
      if (entry.entry_type === 'concept' && entry.concept_id !== null) ids.add(entry.concept_id);
    });
    return ids;
  }, [entries]);

  function ancestorPath(folderId: number | null): FilesystemBreadcrumbSegment[] {
    const path: FilesystemBreadcrumbSegment[] = [];
    let currentId = folderId;

    while (currentId !== null) {
      const entry = entriesById.get(currentId);
      if (!entry) break;
      path.unshift({ id: entry.id, name: entry.name });
      currentId = entry.parent_id;
    }

    path.unshift({ id: null, name: 'Knowledge' });
    return path;
  }

  function navigate(next: Screen) {
    if (next.mode !== 'flowchart') setSearchTarget(undefined);
    setScreen(next);
    window.history.pushState(next, '');
  }

  /** A folder created from the flowchart sidebar is merged straight into the shared entries list — no refetch. */
  function handleEntryCreated(entry: KnowledgeEntry) {
    setEntries((current) => (current ? [...current, entry] : [entry]));
  }

  /** Folders moved or reordered in the flowchart sidebar: the changed rows replace their old versions by id. */
  function handleEntriesChanged(changed: KnowledgeEntry[]) {
    const byId = new Map(changed.map((entry) => [entry.id, entry]));
    setEntries((current) => (current ? current.map((entry) => byId.get(entry.id) ?? entry) : current));
  }

  if (error) {
    return <main className="connection-error" role="alert">
      <p className="proto-status proto-status-error">{error}</p>
      <button type="button" className="flow-btn" onClick={() => { setError(null); setConnectionAttempt((attempt) => attempt + 1); }}>Retry connection</button>
    </main>;
  }

  if (!entries) {
    return <p className="proto-status">Loading…</p>;
  }

  function selectSearchResult(result: WorkspaceSearchResult) {
    const requestId = Date.now();
    // A concept opens its own page in the workspace, like a note.
    setSearchTarget(
      result.kind === 'concept' ? { conceptId: result.concept_id ?? result.id, requestId }
        : result.kind === 'note' ? { noteId: result.note_id ?? result.id, requestId }
          : result.kind === 'folder' ? { folderId: result.id, requestId }
            : { flowchartId: result.flowchart_id ?? result.id, nodeId: result.kind === 'node' ? result.node_id ?? result.id : undefined, requestId },
    );
    if (screen.mode !== 'flowchart') navigate({ mode: 'flowchart' });
  }

  const workspaceTools = <WorkspaceToolbar onSearch={() => setDialog('search')} onSettings={() => setDialog('settings')} />;
  const content = screen.mode === 'flowchart' ? (
      <FlowchartPage
        entries={entries}
        viewStates={viewStates}
        onEntryCreated={handleEntryCreated}
        onEntriesChanged={handleEntriesChanged}
        workspaceTools={workspaceTools}
        searchTarget={searchTarget}
        startInJournal
      />
    ) : screen.mode === 'filesystem' ? (
      <KnowledgePage
        folderId={screen.folderId}
        entries={entries}
        workspaceTools={workspaceTools}
        onOpenFlowcharts={() => navigate({ mode: 'flowchart' })}
        onNavigateFolder={(folderId) => navigate({ mode: 'filesystem', folderId })}
        onOpenConcept={(conceptId, name, fromFolderId) =>
          navigate({ mode: 'graph', originFolderId: fromFolderId, trail: [{ id: conceptId, name }] })
        }
      />
    ) : (
    <GraphPage
      trail={screen.trail}
      filesystemBreadcrumb={ancestorPath(screen.originFolderId)}
      linkedConceptIds={linkedConceptIds}
      workspaceTools={workspaceTools}
      onTrailChange={(trail) => navigate({ mode: 'graph', originFolderId: screen.originFolderId, trail })}
      onExitToFilesystem={(folderId) => navigate({ mode: 'filesystem', folderId })}
      onOpenFlowcharts={() => navigate({ mode: 'flowchart' })}
    />
  );
  return <>{content}
    {workspaceNotice && <div className="workspace-notice" role="status">{workspaceNotice}<button type="button" onClick={() => setWorkspaceNotice(null)} aria-label="Dismiss notice">Close</button></div>}
    {dialog === 'search' && <WorkspaceSearch onClose={() => setDialog(null)} onSelect={selectSearchResult} />}
    {dialog === 'trash' && <WorkspaceTrash onClose={() => setDialog(null)} />}
    {dialog === 'help' && <WorkspaceHelp onClose={() => setDialog(null)} />}
    {dialog === 'settings' && <WorkspaceSettings onClose={() => setDialog(null)} onTrash={() => setDialog('trash')} onHelp={() => setDialog('help')} onCommands={() => setDialog('commands')} />}
    {dialog === 'commands' && <CommandGuide onClose={() => setDialog(null)} />}
  </>;
}

export default App;
