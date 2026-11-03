export type RecallLevel = 'High' | 'Medium' | 'Low';

/** Buckets a review need (0 = freshly seen, 1 = forgotten) for the Review list and the sidebar's colour hint. */
export function needLevel(need: number): RecallLevel {
  if (need >= 0.5) return 'High';
  if (need >= 0.25) return 'Medium';
  return 'Low';
}
