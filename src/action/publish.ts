// GitHub Action, step 2 of 2: turns a finished Report into one Check Run and one PR comment
// that is updated in place on every push (decision #51).
// Takes: the Report, its text form, the PR context and a GitHubApi. Returns: what was posted.
// The analysis never talks to the network; only this step does, through GitHubApi.
import type { Report } from '../types.js';
import { withFeedbackLinks, type FeedbackSource } from './feedback.js';

/** Hidden first line of our comment, so the next push finds and edits it instead of adding one. */
export const MARKER = '<!-- diffwatch:report -->';

/** GitHub allows 65,536 characters in a comment or Check Run summary; leave room for the footer. */
export const MAX_REPORT = 60_000;

export type Conclusion = 'success' | 'neutral' | 'failure';

export type CheckRunRequest = {
  name: 'DiffWatch';
  head_sha: string;
  status: 'completed';
  conclusion: Conclusion;
  output: { title: string; summary: string };
};

export type IssueComment = { id: number; body?: string | null; user?: { type?: string } | null };

/** The four GitHub calls the Action needs. github.ts implements them with fetch; tests fake them. */
export type GitHubApi = {
  createCheckRun(request: CheckRunRequest): Promise<void>;
  listComments(): Promise<IssueComment[]>;
  createComment(body: string): Promise<void>;
  updateComment(id: number, body: string): Promise<void>;
};

export type PublishContext = {
  headSha: string;
  /** Input `fail-on-breaking`: make the Check Run fail (not just neutral) on a breaking change. */
  failOnBreaking: boolean;
  /** A PR from a fork gets a read-only token on `pull_request`: nothing can be posted. */
  readOnly: boolean;
  /** Set only for a public repo: the "Not useful?" links then name the PR (decision #53). */
  source?: FeedbackSource;
};

export type PublishResult = { checkRun: boolean; comment: 'created' | 'updated' | 'skipped' };

/**
 * A breaking change makes the Check Run neutral, not failed, by default: DiffWatch says where
 * to look, it doesn't decide whether a break is intended (a major release may want it).
 */
export function conclusionFor(report: Report, failOnBreaking: boolean): Conclusion {
  if (report.summary.breaking === 0) return 'success';
  return failOnBreaking ? 'failure' : 'neutral';
}

export function reportTitle(report: Report): string {
  const { breaking, possiblyBreaking, nonBreaking } = report.summary;
  const set = report.summary.breakingCallersUpdated;
  const apart = set === undefined ? '' : ` · ${set} breaking (internal) with all callers updated`;
  return `${breaking} breaking · ${possiblyBreaking} possibly breaking · ${nonBreaking} non-breaking${apart}`;
}

export function checkRunRequest(report: Report, reportText: string, headSha: string, failOnBreaking: boolean): CheckRunRequest {
  return {
    name: 'DiffWatch',
    head_sha: headSha,
    status: 'completed',
    conclusion: conclusionFor(report, failOnBreaking),
    output: { title: reportTitle(report), summary: truncate(reportText, MAX_REPORT) },
  };
}

export function commentBody(reportText: string, headSha: string): string {
  const footer = `<sub>Updated for \`${headSha.slice(0, 7)}\`. DiffWatch only reads files from git: nothing in this PR was installed or run.</sub>`;
  return `${MARKER}\n${truncate(reportText, MAX_REPORT)}\n\n${footer}\n`;
}

/**
 * Our earlier comment: the first one written by a bot that starts with the marker. A person
 * quoting the marker isn't a bot, so their comment is never overwritten.
 */
export function findOwnComment(comments: IssueComment[]): number | undefined {
  return comments.find((comment) => comment.user?.type === 'Bot' && (comment.body ?? '').startsWith(MARKER))?.id;
}

/** Cuts at the last line break that fits, so Markdown isn't broken mid-line. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const note = '\n\n_Report cut to fit GitHub’s limit: the full report is in the job summary._';
  const room = text.slice(0, max - note.length);
  const lastBreak = room.lastIndexOf('\n');
  return `${lastBreak > 0 ? room.slice(0, lastBreak) : room}${note}`;
}

export async function publish(report: Report, reportText: string, context: PublishContext, api: GitHubApi): Promise<PublishResult> {
  if (context.readOnly) return { checkRun: false, comment: 'skipped' };
  await api.createCheckRun(checkRunRequest(report, reportText, context.headSha, context.failOnBreaking));
  // Links only in the comment: the Check Run and the CLI keep the plain report.
  const body = commentBody(withFeedbackLinks(reportText, report.findings, context.source), context.headSha);
  const existing = findOwnComment(await api.listComments());
  if (existing === undefined) {
    await api.createComment(body);
    return { checkRun: true, comment: 'created' };
  }
  await api.updateComment(existing, body);
  return { checkRun: true, comment: 'updated' };
}
