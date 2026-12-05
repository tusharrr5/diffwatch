// Entry point with its own code AND a re-export (like ky's source/index.ts), so it is not a
// pure barrel: going through it counts as a hop.
import { clamp } from './range';

export { clamp } from './range';

export function percent(n: number): string {
  return `${clamp(n)}%`;
}
