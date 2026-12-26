import { useEffect, useState } from 'react';

import { api } from '../api/client';
import type { RecallReviewItem } from '../types';
import { WorkspaceDialog } from '../workspace/WorkspaceTools';
import { needLevel } from './recallNeed';

const DAY_MS = 86_400_000;

/** "today", "yesterday", "5 days ago", "3 weeks ago", "2 months ago". */
export function timeAgo(iso: string, now = Date.now()): string {
  const days = Math.floor((now - new Date(iso).getTime()) / DAY_MS);
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

export { needLevel };

type Props = {
  onClose: () => void;
  onOpenFlowchart: (flowchartId: number) => void;
  onOpenConcept: (conceptId: number) => void;
  onTest: (flowchartId: number) => void;
  /** Takes a flowchart out of the recall list; resolves once saved. */
  onRemove: (flowchartId: number) => Promise<void>;
};

/**
 * The flowcharts the user put in recall, most in need of review first, whether or not they are due yet. Ones never
 * opened since being added are listed separately: there is nothing to forget until something has been seen.
 */
export function RecallReviewList({ onClose, onOpenFlowchart, onOpenConcept, onTest, onRemove }: Props) {
  const [items, setItems] = useState<RecallReviewItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.recallReviewList()
      .then((next) => { if (active) setItems(next); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : 'Could not load the review list'); });
    return () => { active = false; };
  }, []);

  async function remove(flowchartId: number) {
    try {
      await onRemove(flowchartId);
      setItems((current) => current?.filter((item) => item.flowchart_id !== flowchartId) ?? current);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the flowchart');
    }
  }

  const studied = (items ?? []).filter((item) => item.seen_steps > 0);
  const unopened = (items ?? []).filter((item) => item.seen_steps === 0);

  return (
    <WorkspaceDialog title="Review list" onClose={onClose} className="recall-review-dialog">
      <p className="recall-review-intro">The flowcharts you added to recall, ordered from most to least in need of review. A flowchart is due once none of its steps has been looked at within its review interval.</p>
      {error && <p className="flow-error" role="alert">{error}</p>}
      {!items && !error && <p className="workspace-message" role="status">Loading…</p>}
      {items && !items.length && <p className="workspace-message">No flowcharts in recall yet. Open one full size and choose Recall › Add this flowchart to recall.</p>}
      {studied.length > 0 && (
        <ol className="recall-review-list" aria-label="Flowcharts to review">
          {studied.map((item) => <ReviewRow key={item.flowchart_id} item={item} onOpenFlowchart={onOpenFlowchart} onOpenConcept={onOpenConcept} onTest={onTest} onRemove={remove} />)}
        </ol>
      )}
      {unopened.length > 0 && (
        <details className="recall-review-unopened" open={!studied.length}>
          <summary>Not opened yet ({unopened.length})</summary>
          <ul aria-label="Flowcharts not opened yet">
            {unopened.map((item) => (
              <li key={item.flowchart_id}>
                <button type="button" className="recall-review-name" onClick={() => onOpenFlowchart(item.flowchart_id)}>{item.name}</button>
                <small>{item.total_steps} {item.total_steps === 1 ? 'step' : 'steps'}</small>
                <button type="button" className="recall-review-remove" onClick={() => void remove(item.flowchart_id)} aria-label={`Remove ${item.name} from recall`}>Remove</button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </WorkspaceDialog>
  );
}

function ReviewRow({ item, onOpenFlowchart, onOpenConcept, onTest, onRemove }: { item: RecallReviewItem } & Omit<Props, 'onClose'>) {
  const percent = Math.round(item.need * 100);
  const level = needLevel(item.need);
  return (
    <li className="recall-review-row" data-testid="recall-review-row">
      <div className="recall-review-main">
        <button type="button" className="recall-review-name" onClick={() => onOpenFlowchart(item.flowchart_id)}>{item.name}</button>
        {item.due && <span className="recall-review-due">Due</span>}
        <span className={`recall-review-need recall-review-need-${level.toLowerCase()}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={`Review need: ${level}`}>
          <span style={{ width: `${percent}%` }} />
        </span>
        <span className="recall-review-level">{level}</span>
        <button type="button" className="flow-btn" onClick={() => onTest(item.flowchart_id)} aria-label={`Test ${item.name}`}>Test</button>
        <button type="button" className="recall-review-remove" onClick={() => void onRemove(item.flowchart_id)} aria-label={`Remove ${item.name} from recall`} title="Remove from recall">Remove</button>
      </div>
      <small className="recall-review-meta">
        Last seen {item.last_seen_at ? timeAgo(item.last_seen_at) : 'never'} · {item.due_steps} of {item.total_steps} {item.total_steps === 1 ? 'step' : 'steps'} due
        {item.seen_steps < item.total_steps ? ` · ${item.total_steps - item.seen_steps} never seen` : ''}
      </small>
      {item.concepts.length > 0 && (
        <span className="recall-review-concepts">
          {item.concepts.map((concept) => <button type="button" key={concept.id} onClick={() => onOpenConcept(concept.id)}>{concept.name}</button>)}
        </span>
      )}
    </li>
  );
}
