// GitHub Action, step 2 of 2: turns a finished Report into one Check Run and one PR comment
// that is updated in place on every push (decision #51).
// Takes: the Report, its text form, the PR context and a GitHubApi. Returns: what was posted, and
// warnings for what could not be (decision #56). The analysis never talks to the network; only this step does.
import { formatText } from '../report/text.js';
import type { Report } from '../types.js';
import { feedbackLine, type FeedbackSource } from './feedback.js';
import { GitHubError } from './github.js';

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

/** The GitHub calls the Action needs. github.ts implements them with fetch; tests fake them. */
export type GitHubApi = {
  createCheckRun(request: CheckRunRequest): Promise<void>;
  listComments(): Promise<IssueComment[]>;
  /** Returns the new comment's id. */
  createComment(body: string): Promise<number>;
  updateComment(id: number, body: string): Promise<void>;
  /** Only ever called on a comment this Action created (see `publish`). */
  deleteComment(id: number): Promise<void>;
  /** The PR's head commit now, which may be newer than the one this run analyzed. */
  pullHeadSha(): Promise<string>;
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

export type PublishResult = {
  checkRun: boolean;
  /** `stale`: a newer commit was pushed while this run worked, so its comment is left alone. */
  comment: 'created' | 'updated' | 'skipped' | 'stale' | 'no-permission';
  /** What could not be posted and why, for the job log. The report is in the job summary either way. */
  warnings: string[];
};

/**
 * A breaking change makes the Check Run neutral, not failed, by default: DiffWatch says where
 * to look, it doesn't decide whether a break is intended (a major release may want it).
 */
export function conclusionFor(report: Report, failOnBreaking: boolean): Conclusion {
  // An incomplete analysis is never a pass: findings may be missing (decision #61). Under
  // fail-on-breaking it fails, since "no break found" could not be established.
  if (report.incomplete !== undefined) return failOnBreaking ? 'failure' : 'neutral';
  if (report.summary.breaking === 0) return 'success';
  return failOnBreaking ? 'failure' : 'neutral';
}

export function reportTitle(report: Report): string {
  const { breaking, possiblyBreaking, nonBreaking } = report.summary;
  const set = report.summary.breakingCallersUpdated;
  const apart = set === undefined ? '' : ` · ${set} breaking (internal) with all callers updated`;
  const counts = `${breaking} breaking · ${possiblyBreaking} possibly breaking · ${nonBreaking} non-breaking${apart}`;
  return report.incomplete === undefined ? counts : `Incomplete analysis (${report.incomplete.map((hit) => hit.limit).join(', ')}) · ${counts}`;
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
/** The oldest comment this Action wrote: a bot's, starting with the marker. GitHub ids only grow. */
export function findOwnComment(comments: IssueComment[]): number | undefined {
  const own = comments.filter((comment) => comment.user?.type === 'Bot' && (comment.body ?? '').startsWith(MARKER)).map((c) => c.id);
  return own.length === 0 ? undefined : Math.min(...own);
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
  const warnings: string[] = [];
  if (context.readOnly) return { checkRun: false, comment: 'skipped', warnings };

  let checkRun = true;
  try {
    await api.createCheckRun(checkRunRequest(report, reportText, context.headSha, context.failOnBreaking));
  } catch (error) {
    if (!isMissingPermission(error)) throw error;
    checkRun = false;
    warnings.push(`Could not post the Check Run (${error.status}: ${error.body.slice(0, 200)}). Give the workflow \`checks: write\`.`);
  }

  try {
    // A Check Run belongs to one commit, so posting it is always right. The comment is shared by
    // every push: if a newer commit exists, its own run owns the comment, and this older report
    // must not overwrite it, even if this run finishes last (audit finding A5).
    // Links only in the comment: the Check Run and the CLI keep the plain report.
    const linked = formatText(report, { afterHeading: (finding) => feedbackLine(finding, context.source) });
    const body = commentBody(linked, context.headSha);
    const existing = findOwnComment(await api.listComments());
    // The head is read last, right before the write: GitHub has no conditional write for comments,
    // so the window in which a newer push can slip in is this one request (decision #68).
    if ((await api.pullHeadSha()) !== context.headSha) return { checkRun, comment: 'stale', warnings };
    if (existing !== undefined) {
      await api.updateComment(existing, body);
      return { checkRun, comment: 'updated', warnings };
    }
    const created = await api.createComment(body);
    // Two runs on the same commit (a re-run, two events) can both find no comment and both create
    // one. The oldest wins: a run whose new comment isn't the oldest deletes its own and updates
    // the oldest, so the PR ends with one comment whichever run finishes last.
    const oldest = findOwnComment(await api.listComments());
    if (oldest !== undefined && oldest !== created && oldest < created) {
      await api.deleteComment(created);
      await api.updateComment(oldest, body);
      return { checkRun, comment: 'updated', warnings };
    }
    return { checkRun, comment: 'created', warnings };
  } catch (error) {
    if (!isMissingPermission(error)) throw error;
    warnings.push(`Could not post the PR comment (${error.status}: ${error.body.slice(0, 200)}). Give the workflow \`pull-requests: write\`.`);
    return { checkRun, comment: 'no-permission', warnings };
  }
}

/**
 * A token without the right permission (a Dependabot PR, a workflow without `permissions:`) gets
 * 403, or 404 for a repo it can't see. Only that is softened to a warning: the report is still in
 * the job summary. A rate limit is also 403 but is a real failure, as is anything else.
 */
function isMissingPermission(error: unknown): error is GitHubError {
  return error instanceof GitHubError && !error.rateLimited && (error.status === 403 || error.status === 404);
}

/**
 * With `fail-on-breaking`, the Check Run is the gate. If it could not be posted (fork PR, missing
 * permission), the job itself fails instead, so the gate never disappears silently (finding A6).
 */
export function keepGate(report: Report, failOnBreaking: boolean, result: PublishResult): boolean {
  return failOnBreaking && conclusionFor(report, true) === 'failure' && !result.checkRun;
}
