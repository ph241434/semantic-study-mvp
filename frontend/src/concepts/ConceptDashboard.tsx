import { useEffect, useState, type KeyboardEvent } from 'react';

import { api } from '../api/client';
import { timeAgo } from '../flowchart/RecallReviewList';
import type { RecallDashboard, RecallGrades } from '../types';
import { dayCount, GRADES, remembered, reviewCount } from './grades';

const RANGES = [{ days: 30, label: '30 days' }, { days: 91, label: '3 months' }, { days: 364, label: 'Year' }];

type Props = {
  /** How many of the due concepts a test takes at once; 0 when nothing is due. */
  testCount: number;
  onTest: () => void;
  onPreviewConcept: (conceptId: number) => void;
  onClose: () => void;
};

/** A day sent as "2026-12-15", at noon here, so counting days from it isn't thrown off by a clock change. */
const day = (iso: string) => new Date(`${iso}T12:00:00`);
const noon = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
const shortDay = (iso: string) => `${day(iso).getMonth() + 1}/${day(iso).getDate()}`;
const fullDay = (iso: string) => `${shortDay(iso)}/${day(iso).getFullYear()}`;

/** When a concept's next answer is due, by the calendar: "now", "tomorrow", "in 5 days". */
function dueIn(iso: string): string {
  const days = Math.round((day(iso).getTime() - noon(new Date()).getTime()) / 86_400_000);
  return days < 1 ? 'now' : days === 1 ? 'tomorrow' : `in ${dayCount(days)}`;
}

/** The chart's top: the next round number, so its halfway line is a whole number too. */
function roundTop(most: number): number {
  return [2, 4, 6, 10, 20, 30, 40, 60, 80, 100].find((top) => top >= most) ?? Math.ceil(most / 100) * 100;
}

/**
 * How reviews of concepts have gone: what is due now, then the grades given over the chosen days, by day, by attribute
 * and by concept, the hardest first. Opened from Recall › Dashboard.
 */
export function ConceptDashboard({ testCount, onTest, onPreviewConcept, onClose }: Props) {
  const [days, setDays] = useState(RANGES[0].days);
  const [report, setReport] = useState<RecallDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setError(null);
    api.recallDashboard(days)
      .then((next) => { if (active) setReport(next); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : 'Could not load the dashboard'); });
    return () => { active = false; };
  }, [days]);

  const reviews = report ? reviewCount(report.totals) : 0;
  return (
    <section className="concept-recall concept-dashboard" aria-label="Dashboard" data-testid="concept-dashboard">
      <div className="concept-recall-page">
        <header>
          <h1>Dashboard</h1>
          <button type="button" className="flow-btn" onClick={onClose}>Close</button>
        </header>
        {error && <p role="alert" className="flow-error">{error}</p>}
        {!report && !error && <p role="status">Loading…</p>}
        {report && !report.concepts.length && <p>Nothing to report yet. Choose attributes in Settings › Ask about, and concepts that have them are listed here.</p>}
        {report && report.concepts.length > 0 && (
          <div aria-busy={report.days !== days && !error}>
            <div className="dashboard-due">
              <Figures items={[['Answers due now', report.due_answers], ['Due in the next 7 days', report.due_soon], ['Reviewed today', report.reviewed_today]]} />
              {testCount > 0 && <button type="button" className="flow-btn" onClick={onTest}>Test {testCount === 1 ? '1 concept' : `${testCount} concepts`}</button>}
            </div>

            <div className="dashboard-range" role="group" aria-label="Show the last">
              {RANGES.map((range) => <button key={range.days} type="button" className="flow-btn" aria-pressed={days === range.days} onClick={() => setDays(range.days)}>{range.label}</button>)}
            </div>
            <Figures items={[['Answers reviewed', reviews], ['Remembered', remembered(report.totals)]]} />
            {reviews > 0 ? <ReviewChart report={report} /> : <p>No reviews in these days.</p>}

            {report.attributes.length > 0 && <>
              <h2>By attribute</h2>
              <div className="dashboard-table"><table>
                <thead><tr><th scope="col">Attribute</th><GradeHeads /></tr></thead>
                <tbody>
                  {report.attributes.map((item) => <tr key={item.attribute}><th scope="row"><span className="note-attribute">{item.attribute}</span></th><GradeCells counts={item} /></tr>)}
                </tbody>
              </table></div>
            </>}

            <h2>By concept, hardest first</h2>
            <div className="dashboard-table"><table>
              <thead><tr><th scope="col">Concept</th><GradeHeads /><th scope="col">Last</th><th scope="col">Next due</th></tr></thead>
              <tbody>
                {report.concepts.map((item) => (
                  <tr key={item.concept_id}>
                    <th scope="row"><button type="button" className="note-concept" data-concept={item.concept_id} onClick={() => onPreviewConcept(item.concept_id)}>{item.name}</button></th>
                    <GradeCells counts={item} />
                    <td>{item.last_reviewed_at ? timeAgo(noon(new Date(item.last_reviewed_at)).toISOString(), noon(new Date()).getTime() + 3_600_000) : 'never'}</td>
                    <td>{item.next_due ? dueIn(item.next_due) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <p className="dashboard-note">Remembered is every answer not graded Again.</p>
          </div>
        )}
      </div>
    </section>
  );
}

function Figures({ items }: { items: [string, number | string][] }) {
  return <dl className="dashboard-figures">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

const GradeHeads = () => <>{GRADES.map((grade) => <th key={grade.key} scope="col">{grade.label}</th>)}<th scope="col">Remembered</th></>;
const GradeCells = ({ counts }: { counts: RecallGrades }) => <>{GRADES.map((grade) => <td key={grade.key}>{counts[grade.key]}</td>)}<td>{remembered(counts)}</td></>;

/**
 * A bar for each day (or week), its grades stacked with Again at the bottom. The line under it gives the numbers: for all
 * the days, or for the bar under the pointer or reached with the arrow keys.
 */
function ReviewChart({ report }: { report: RecallDashboard }) {
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => setAt(null), [report]);
  const { periods } = report;
  const weekly = periods[0].start !== periods[0].end;
  const top = roundTop(Math.max(...periods.map(reviewCount)));
  const shown = at === null ? null : periods[at];
  const counts = shown ?? report.totals;
  const middle = Math.floor((periods.length - 1) / 2);

  function onKeyDown(event: KeyboardEvent) {
    const last = periods.length - 1;
    const next = event.key === 'ArrowLeft' ? Math.max(0, (at ?? periods.length) - 1)
      : event.key === 'ArrowRight' ? Math.min(last, (at ?? last - 1) + 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
    if (next === null) return;
    event.preventDefault();
    setAt(next);
  }

  return (
    <figure className="dashboard-chart">
      <div className="dashboard-plot" role="group" tabIndex={0} aria-label={`Answers reviewed each ${weekly ? 'week' : 'day'}. The left and right arrow keys go through them.`}
        onKeyDown={onKeyDown} onBlur={() => setAt(null)} onMouseLeave={() => setAt(null)}>
        {[top, top / 2, 0].map((value) => <span key={value} className="dashboard-line" style={{ bottom: `${(value / top) * 100}%` }} aria-hidden="true"><small>{value}</small></span>)}
        <div className="dashboard-bars">
          {periods.map((period, index) => (
            <div key={period.start} className={index === at ? 'dashboard-slot dashboard-slot-on' : 'dashboard-slot'} data-testid="dashboard-bar" onMouseEnter={() => setAt(index)}>
              <div className="dashboard-bar" style={{ height: `${(reviewCount(period) / top) * 100}%` }}>
                {GRADES.map((grade) => period[grade.key] > 0 && <span key={grade.key} className={`grade-${grade.key}`} style={{ flexGrow: period[grade.key] }} />)}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="dashboard-dates" aria-hidden="true">{[0, middle, periods.length - 1].map((index) => <span key={index}>{shortDay(periods[index].start)}</span>)}</div>
      <figcaption aria-live="polite">
        <span>{!shown ? `All, by ${weekly ? 'week' : 'day'}` : weekly ? `${shortDay(shown.start)} – ${fullDay(shown.end)}` : fullDay(shown.start)}</span>
        {GRADES.map((grade) => <span key={grade.key}><i className={`grade-${grade.key}`} aria-hidden="true" />{grade.label} {counts[grade.key]}</span>)}
      </figcaption>
    </figure>
  );
}
