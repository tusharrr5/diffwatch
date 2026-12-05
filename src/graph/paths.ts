// Small helpers for comparing dependency paths, shared by stage 4 (consumers) and stage 5 (tests).
// Takes: PathStep[] paths. Returns: their distance, a stable text key, and which one is "better".
import type { PathStep } from '../types.js';

/** Hops that count toward distance: every 'importer' step. Barrels and the origin count 0. */
export function distanceOf(path: PathStep[]): number {
  return path.filter((step) => step.role === 'importer').length;
}

export function pathKey(path: PathStep[]): string {
  return path.map((step) => `${step.file}#${step.name}`).join(' > ');
}

/**
 * The best path is the one with the fewest importer hops, then the fewest steps overall,
 * then the alphabetically first key. A total order means the choice is always the same.
 */
export function isBetterPath(candidate: PathStep[], current: PathStep[] | undefined): boolean {
  if (current === undefined) return true;
  const byDistance = distanceOf(candidate) - distanceOf(current);
  if (byDistance !== 0) return byDistance < 0;
  const bySteps = candidate.length - current.length;
  if (bySteps !== 0) return bySteps < 0;
  return pathKey(candidate) < pathKey(current);
}
