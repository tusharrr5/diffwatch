// Decides whether a consumer was already updated in this PR, or still needs review.
// Takes: the consumer's Reach, its FileChange (if the PR touched it), and the file at base.
// Returns: ConsumerStatus. "Updated" means the PR changed the lines that USE the export (decision #9).
import { Node, type SourceFile } from 'ts-morph';
import type { Reach } from '../graph/consumers.js';
import { overlaps } from '../symbols/declarations.js';
import type { ConsumerStatus, FileChange, LineRange } from '../types.js';

export function consumerStatus(reach: Reach, change: FileChange | undefined, baseFile: SourceFile | undefined): ConsumerStatus {
  if (change === undefined) return 'needs-review';
  const touched = usageLines(reach, baseFile).some((lines) => overlaps(lines, change.baseRanges));
  return touched ? 'updated-in-pr' : 'needs-review';
}

/**
 * The import statement, plus every line where the file mentions a name it imported.
 * Base lines, because the graph (and so the import) comes from the base commit.
 */
function usageLines(reach: Reach, baseFile: SourceFile | undefined): LineRange[] {
  const lines: LineRange[] = [reach.edge.lines];
  const names = new Set(reach.localNames.filter((name) => name !== '*' && name !== ''));
  baseFile?.forEachDescendant((node) => {
    if (Node.isIdentifier(node) && names.has(node.getText())) {
      const line = node.getStartLineNumber();
      lines.push({ start: line, end: line });
    }
  });
  return lines;
}
