export function clamp(n: number, max = 100): number {
  return Math.min(Math.max(n, 0), max);
}
