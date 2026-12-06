// New file in this change: statistics helpers. Nothing imports it yet.

/** The middle values of a list. */
export type Summary = { min: number; max: number; median: number };

/** Middle value of a sorted copy of the list; 0 for an empty list. */
export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}
