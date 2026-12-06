// Puts every list in a Report into its documented order (see the Report type in src/types.ts).
// Takes: a Report. Returns: a new Report with sorted lists. Also: how to pick the worst severity.
// Sorting in one place is what makes the output byte-identical from run to run.
import { RULE_SEVERITY } from '../contracts/compare.js';
import { compareText } from '../graph/buildGraph.js';
import type { Report, Severity } from '../types.js';

const SEVERITY_ORDER: Severity[] = ['breaking', 'possibly-breaking', 'non-breaking'];

// RULE_SEVERITY's keys are written in the same order as the ContractRule type.
const RULE_ORDER = Object.keys(RULE_SEVERITY);

export function worstSeverity(severities: Severity[]): Severity {
  const worstIndex = Math.min(...severities.map((s) => SEVERITY_ORDER.indexOf(s)));
  return SEVERITY_ORDER[worstIndex] ?? 'non-breaking';
}

export function sortReport(report: Report): Report {
  return {
    ...report,
    findings: report.findings
      .map((finding) => ({
        ...finding,
        changes: [...finding.changes].sort(
          (a, b) => RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule) || compareText(a.detail, b.detail),
        ),
        consumers: [...finding.consumers].sort((a, b) => compareText(a.file, b.file)),
        // Tests that name the changed export first: they exercise it, not just something near it.
        // Then the test next to the changed file (decision #45), then tests whose file name points
        // at it (decision #40), then the nearest.
        tests: [...finding.tests].sort(
          (a, b) =>
            Number(b.importsChangedName) - Number(a.importsChangedName) ||
            Number(b.colocated === true) - Number(a.colocated === true) ||
            Number(b.nameMatch !== undefined) - Number(a.nameMatch !== undefined) ||
            a.distance - b.distance ||
            compareText(a.file, b.file),
        ),
      }))
      .sort((a, b) => compareText(a.export.file, b.export.file) || compareText(a.export.name, b.export.name)),
    globalImpact: [...report.globalImpact].sort((a, b) => compareText(a.file, b.file)),
    ...(report.hiddenMentionOnly ? { hiddenMentionOnly: [...report.hiddenMentionOnly].sort(compareText) } : {}),
    ...(report.hiddenCovered ? { hiddenCovered: [...report.hiddenCovered].sort(compareText) } : {}),
    ...(report.addedExports ? { addedExports: [...report.addedExports].sort(compareText) } : {}),
    untraced: [...report.untraced].sort(
      (a, b) => compareText(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compareText(a.reason, b.reason),
    ),
  };
}
