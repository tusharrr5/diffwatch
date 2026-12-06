// Decides whether a breaking change is already handled inside this PR (decision #52).
// Takes: a built Finding. Returns: true if it is internal and every caller was updated in this PR,
// so it can't break anything: it is shown as such and left out of the headline's breaking count.
import type { Finding } from '../types.js';

/**
 * Needs evidence, not just absence: at least one caller, and all of them updated in this PR.
 * "Callers" are the files that import the export and the tests that import it by name; a test
 * that only reaches it through other files doesn't call it. With no caller at all, the export
 * may still be used inside its own file by another export (`PriceOptions` in `DisplayOptions`),
 * whose own finding is the one to look at, so this stays an ordinary breaking finding.
 */
export function everyCallerUpdated(finding: Finding): boolean {
  if (finding.severity !== 'breaking' || finding.visibility !== 'internal') return false;
  const callers = [...finding.consumers, ...finding.tests.filter((test) => test.importsChangedName)];
  return callers.length > 0 && callers.every((caller) => caller.status === 'updated-in-pr');
}
