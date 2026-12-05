// Private helper: not exported, so no other file can import it.
function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** Adds two numbers. */
export function add(a: number, b: number): number {
  return a + b;
}

/** Multiplies two numbers. Re-exported by the barrel as `times`. */
export function multiply(a: number, b: number): number {
  // Rounds away floating-point noise such as 0.1 * 3 = 0.30000000000000004.
  return Number((a * b).toFixed(10));
}

/** Mean of a list, rounded to 2 decimal places. Uses the private roundTo(). */
export function average(values: number[]): number {
  if (values.length === 0) return 0;
  const total = values.reduce((sum, value) => sum + value, 0);
  return roundTo(total / values.length, 2);
}
