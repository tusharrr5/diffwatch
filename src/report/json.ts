// Formats a Report as JSON for `--json`.
// Takes: a (sorted) Report. Returns: pretty-printed JSON text ending in a newline.
// Kept separate from text.ts so machine output never depends on human-facing wording.
import type { Report } from '../types.js';

export function formatJson(report: Report): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}
