import type { Rating, RecallGrades } from '../types';

/** The four grades, hardest first, as in Anki. Their number keys are 1 to 4. */
export const GRADES: { value: Rating; key: keyof RecallGrades; label: string }[] = [
  { value: 'AGAIN', key: 'again', label: 'Again' },
  { value: 'HARD', key: 'hard', label: 'Hard' },
  { value: 'GOOD', key: 'good', label: 'Good' },
  { value: 'EASY', key: 'easy', label: 'Easy' },
];

export const reviewCount = (counts: RecallGrades) => counts.again + counts.hard + counts.good + counts.easy;

/** The share of answers not graded Again, or a dash when there are none. */
export function remembered(counts: RecallGrades): string {
  const total = reviewCount(counts);
  return total ? `${Math.round(((total - counts.again) / total) * 100)}%` : '–';
}

export const dayCount = (days: number) => `${days} ${days === 1 ? 'day' : 'days'}`;
