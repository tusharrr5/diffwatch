// "Not useful?" links in the PR comment, so noise can be counted (decision #53).
// Takes: the report text and its findings. Returns: the text with one link under each finding's
// heading, opening a prefilled issue on DiffWatch's own repo. Nothing is sent unless a person submits it.
import type { Finding } from '../types.js';

/** Where feedback goes: DiffWatch's issue tracker, so noise is measured across every repo using it. */
export const FEEDBACK_REPO = 'tusharrr5/diffwatch';

/** The PR the finding came from. Only passed for a public repo: a private repo's name never goes in the link. */
export type FeedbackSource = { repository: string; pullNumber: number };

export function feedbackUrl(finding: Finding, source?: FeedbackSource): string {
  const rules = [...new Set(finding.changes.map((change) => change.rule))].join(', ');
  const lines = [
    `**Finding:** \`${finding.id}\``,
    `**Reported as:** ${finding.severity} (${rules}), ${finding.visibility}`,
    ...(source === undefined ? [] : [`**PR:** https://github.com/${source.repository}/pull/${source.pullNumber}`]),
    '',
    '**Why it was not useful** (wrong severity, not really affected, wrong tests, just noise, …):',
    '',
  ];
  const title = `Not useful: ${finding.id}`;
  return `https://github.com/${FEEDBACK_REPO}/issues/new?title=${encode(title)}&body=${encode(lines.join('\n'))}`;
}

/** encodeURIComponent leaves `(` `)` alone, but an unbalanced one would end a Markdown link early. */
function encode(text: string): string {
  return encodeURIComponent(text).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/** Adds the link on the line right after each finding heading (`## SEVERITY: \`id\` (...)`). */
export function withFeedbackLinks(reportText: string, findings: Finding[], source?: FeedbackSource): string {
  const byId = new Map(findings.map((finding) => [finding.id, finding]));
  const result: string[] = [];
  for (const line of reportText.split('\n')) {
    result.push(line);
    const id = /^## [^`]*: `([^`]+)` \(/.exec(line)?.[1];
    const finding = id === undefined ? undefined : byId.get(id);
    if (finding !== undefined) result.push(`<sub>[Not useful?](${feedbackUrl(finding, source)})</sub>`);
  }
  return result.join('\n');
}
