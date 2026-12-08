// "Not useful?" links in the PR comment, so noise can be counted (decisions #53, #55).
// Takes: a finding and, for a public repo only, the PR it came from. Returns: a link that opens a
// prefilled issue on DiffWatch's own repo. Nothing is sent unless a person reads it and submits it.
import { createHash } from 'node:crypto';
import { code } from '../report/markdown.js';
import type { Finding } from '../types.js';

/** Where feedback goes: DiffWatch's issue tracker, so noise is measured across every repo using it. */
export const FEEDBACK_REPO = 'tusharrr5/diffwatch';

/** The PR the finding came from. Only passed for a public repo. */
export type FeedbackSource = { repository: string; pullNumber: number };

/** Long enough for any real path#name; a crafted 4 KB path can't make the link unusable. */
const MAX_ID = 200;

/**
 * Public repo: the finding id (path#name) and the PR, so the report can be reproduced.
 * Private or unknown: no path, name, repo or PR, since the issue tracker is public and people
 * submit without editing. A hash of the id stands in: the same finding always gets the same
 * reference, so repeated noise still groups together (decision #55).
 */
export function feedbackUrl(finding: Finding, source?: FeedbackSource): string {
  const rules = [...new Set(finding.changes.map((change) => change.rule))].join(', ');
  const kind = finding.export.kind;
  const reference = `${kind} finding ${createHash('sha256').update(finding.id).digest('hex').slice(0, 12)}`;
  const named = source !== undefined;
  const lines = [
    named ? `**Finding:** ${code(capped(finding.id))}` : `**Finding:** ${reference} (names left out: the repo is private or its visibility is unknown)`,
    `**Reported as:** ${finding.severity} (${rules}), ${finding.visibility}`,
    ...(named ? [`**PR:** https://github.com/${source.repository}/pull/${source.pullNumber}`] : []),
    '',
    '**Why it was not useful** (wrong severity, not really affected, wrong tests, just noise, …):',
    '',
  ];
  const title = `Not useful: ${named ? capped(finding.id) : reference}`;
  return `https://github.com/${FEEDBACK_REPO}/issues/new?title=${encode(title)}&body=${encode(lines.join('\n'))}`;
}

/** The line placed under a finding's heading in the PR comment. */
export function feedbackLine(finding: Finding, source?: FeedbackSource): string {
  return `<sub>[Not useful?](${feedbackUrl(finding, source)})</sub>`;
}

function capped(id: string): string {
  return id.length <= MAX_ID ? id : `${id.slice(0, MAX_ID - 1)}…`;
}

/** encodeURIComponent leaves `(` `)` alone, but an unbalanced one would end a Markdown link early. */
function encode(text: string): string {
  return encodeURIComponent(text).replace(/\(/g, '%28').replace(/\)/g, '%29');
}
