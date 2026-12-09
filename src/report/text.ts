// Formats a Report for people: plain text that is also valid Markdown.
// Takes: a (sorted) Report. Returns: the text. No colours, so it reads the same in a terminal,
// a file or a PR comment. Each finding answers: what changed, who is affected, which tests to run.
import type { Consumer, Finding, PathStep, Report, TestHit } from '../types.js';
import { code } from './markdown.js';

export type TextOptions = {
  /** A line to put right under each finding's heading (the PR comment's "Not useful?" link). */
  afterHeading?: (finding: Finding) => string;
};

export function formatText(report: Report, options: TextOptions = {}): string {
  const lines: string[] = [];
  const { summary } = report;
  lines.push(`# DiffWatch: ${report.base.ref} (${short(report.base.sha)}) → ${report.head.ref} (${short(report.head.sha)})`);
  lines.push('');
  lines.push(
    `${summary.breaking} breaking · ${summary.possiblyBreaking} possibly breaking · ` +
      `${summary.nonBreaking} non-breaking · ${summary.filesChanged} file(s) changed` +
      // Not in the breaking total, but never silently dropped (decision #52).
      (summary.breakingCallersUpdated === undefined ? '' : ` · ${summary.breakingCallersUpdated} breaking (internal) with all callers updated`) +
      (report.incomplete === undefined ? '' : ' · INCOMPLETE'),
  );

  if (report.incomplete !== undefined) {
    // First, before any finding: a partial report must never read as a clean one (decision #61).
    lines.push('', '## INCOMPLETE ANALYSIS', '', 'A resource limit was hit, so findings may be missing. Do not read this report as "nothing breaks".', '');
    for (const hit of report.incomplete) {
      lines.push(`- ${hit.limit}: ${hit.detail}. Effect: ${hit.effect}.`);
      if (hit.files !== undefined) lines.push(`  - files: ${hit.files.map((file) => code(file)).join(', ')}`);
    }
  }
  if (report.findings.length === 0) {
    // With blind spots listed below, "nothing changed" would overstate what was checked (decision #73).
    const none = report.untraced.length === 0 ? 'No exported contract changed.' : 'No exported contract changed in what DiffWatch compares; see the blind spots below.';
    lines.push('', report.incomplete === undefined ? none : 'No finding in what could be analyzed.');
  }
  for (const finding of report.findings) lines.push('', ...formatFinding(finding, options));

  if (report.globalImpact.length > 0) {
    lines.push('', '## Global impact', '');
    for (const entry of report.globalImpact) lines.push(`- ${code(entry.file)}: ${entry.reason}`);
  }
  if (report.untraced.length > 0) {
    lines.push('', '## Untraced (blind spots)', '');
    for (const entry of report.untraced) {
      const where = entry.line === undefined ? entry.file : `${entry.file}:${entry.line}`;
      lines.push(`- ${code(where)}: ${entry.reason}`);
    }
  }
  if (report.hiddenMentionOnly !== undefined) {
    lines.push('', `## Hidden (${report.hiddenMentionOnly.length}): only name a changed type, same signature`, '');
    for (const id of report.hiddenMentionOnly) lines.push(`- ${code(id)}`);
    lines.push('', 'Their users are covered by the findings above. Run with --show-mentions to report them in full.');
  }
  if (report.addedExports !== undefined) {
    lines.push('', `## Added exports (${report.addedExports.length}): new, so nothing depends on them yet`, '');
    for (const id of report.addedExports) lines.push(`- ${code(id)}`);
  }
  if (report.hiddenCovered !== undefined) {
    lines.push('', `## Hidden (${report.hiddenCovered.length}): same signature, add no affected file or test`, '');
    for (const id of report.hiddenCovered) lines.push(`- ${code(id)}`);
    lines.push('', 'Each one uses a changed export above that already lists every file and test it reaches. Run with --show-hidden to report them in full.');
  }
  return `${lines.join('\n')}\n`;
}

function formatFinding(finding: Finding, options: TextOptions): string[] {
  const { export: changed } = finding;
  const indirect = changed.indirectVia === undefined ? '' : `, indirect via ${changed.indirectVia.map((n) => code(n)).join(', ')}`;
  const severity = finding.callersUpdated ? 'BREAKING (internal) · all callers updated in this PR' : finding.severity.toUpperCase();
  const heading = `## ${severity}: ${code(finding.id)} (${changed.kind}, ${changed.status}${indirect})`;
  const lines = [heading, ...(options.afterHeading ? [options.afterHeading(finding)] : []), ''];
  if (changed.baseSignature !== undefined) lines.push(`- before: ${code(changed.baseSignature)}`);
  if (changed.headSignature !== undefined) {
    const label = changed.newName === undefined ? 'after' : `after (as ${code(changed.newName)})`;
    lines.push(`- ${label}: ${code(changed.headSignature)}`);
  }
  for (const change of finding.changes) lines.push(`- ${change.severity}: ${change.detail}`);
  lines.push(`- API: ${formatVisibility(finding)}`);

  lines.push('', `### Affected files (${countByCertainty(finding.consumers)})`, '');
  if (finding.consumers.length === 0) lines.push('- none found');
  for (const consumer of finding.consumers) lines.push(...formatConsumer(consumer));

  lines.push('', `### Tests to run (${finding.tests.length})`, '');
  if (finding.tests.length === 0) lines.push('- none found');
  // The list can be long (every test reaching an entry point); the best-ranked few are shown.
  for (const test of finding.tests.slice(0, TESTS_SHOWN)) lines.push(...formatConsumer(test));
  const hidden = finding.tests.length - TESTS_SHOWN;
  if (hidden > 0) lines.push(`- +${hidden} more (all are listed in --json)`);
  return lines;
}

/**
 * "12" when every file is a confirmed use; otherwise the breakdown, so a confirmed consumer and a
 * possible one never read as equally certain (decision #72): "12: 8 confirmed, 2 re-export it, 2 may use it".
 */
export function countByCertainty(consumers: Consumer[]): string {
  const counts = new Map<string, number>();
  for (const consumer of consumers) {
    const kind = consumer.usage === undefined ? 'confirmed' : CERTAINTY_LABEL[consumer.usage];
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  if (counts.size === 0 || (counts.size === 1 && counts.has('confirmed'))) return String(consumers.length);
  const order = ['confirmed', ...new Set(Object.values(CERTAINTY_LABEL))];
  const parts = order.filter((kind) => counts.has(kind)).map((kind) => `${counts.get(kind)} ${kind}`);
  return `${consumers.length}: ${parts.join(', ')}`;
}

const CERTAINTY_LABEL: Record<NonNullable<Consumer['usage']>, string> = {
  're-exports': 're-export it',
  potential: 'may use it',
  'whole-module': 'may use it',
  unresolved: 'unknown use',
};

function formatVisibility(finding: Finding): string {
  if (finding.visibility === 'public' && finding.publicThrough !== undefined) {
    const chain = finding.publicThrough.map((name) => code(name)).join(' → ');
    return `public, through the types of ${chain}, exported via ${formatPath(finding.publicVia ?? [])}`;
  }
  if (finding.visibility === 'public') return `public, exported via ${formatPath(finding.publicVia ?? [])}`;
  if (finding.visibility === 'unknown') return "unknown (package.json names entry points, but none map to a source file)";
  return "internal (no entry point in package.json exports it)";
}

/** Tests listed in the text report; the JSON report keeps every one (decision #33). */
const TESTS_SHOWN = 5;

/** Why a test ranks where it does: "imports it, name matches `math`, ". */
function testReasons(test: TestHit): string {
  const reasons = [
    ...(test.importsChangedName ? ['imports it'] : []),
    ...(test.colocated === true ? ['next to it'] : []),
    ...(test.nameMatch !== undefined ? [`name matches ${code(test.nameMatch)}`] : []),
  ];
  return reasons.map((reason) => `${reason}, `).join('');
}

function formatConsumer(consumer: Consumer | TestHit): string[] {
  const distance = 'distance' in consumer ? `, ${testReasons(consumer)}distance ${consumer.distance}` : '';
  const status = consumer.status === 'updated-in-pr' ? 'updated in this PR' : 'needs review';
  const usage = consumer.usage === undefined ? '' : `, ${USAGE_LABEL[consumer.usage]}`;
  const lines = [`- ${code(consumer.file)} (${status}${usage}${distance})`, `  - via: ${formatPath(consumer.path)}`];
  if (consumer.usageDetail !== undefined) lines.push(`  - ${consumer.usage === 're-exports' ? 'exposure' : 'not confirmed'}: ${consumer.usageDetail}`);
  return lines;
}

/** Exposure (decision #72) or a use that isn't confirmed (decision #65); a confirmed use gets no label. */
const USAGE_LABEL: Record<NonNullable<Consumer['usage']>, string> = {
  're-exports': 're-exports it, no use here',
  potential: 'may use it',
  'whole-module': 'may use it: takes the whole module',
  unresolved: 'use unknown',
};

/** e.g. src/lib/format.ts#formatPrice → [barrel] src/lib/index.ts → src/services/profile.ts ('../lib') */
function formatPath(path: PathStep[]): string {
  return path
    .map((step) => {
      if (step.role === 'origin') return code(`${step.file}#${step.name}`);
      const barrel = step.role === 'barrel' ? '[barrel] ' : '';
      const how = step.specifier === undefined ? '' : ` (${code(step.specifier)})`;
      return `${barrel}${code(step.file)}${how}`;
    })
    .join(' → ');
}

function short(sha: string): string {
  return sha.slice(0, 7);
}
