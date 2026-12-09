// GitHub Action entry point, run by action.yml after it has fetched the PR's commits (no checkout).
// Takes: environment variables set by action.yml and GitHub (see readInputs). Does: analyze base vs
// head, write the report to the job summary, then post the Check Run and the PR comment (publish.ts).
import { workflowCommand } from './commands.js';
import { appendFileSync, readFileSync } from 'node:fs';
import { analyzeIsolated } from '../isolated.js';
import { anthropicProvider } from '../explain/anthropic.js';
import { explainOrFallback, formatOutcome } from '../explain/grounded.js';
import { formatText } from '../report/text.js';
import { gitHubApi } from './github.js';
import { keepGate, publish } from './publish.js';

type Inputs = {
  repoDir: string;
  base: string;
  head: string;
  pullNumber: number;
  repository: string;
  apiUrl: string;
  token: string;
  failOnBreaking: boolean;
  readOnly: boolean;
  /** Public repos only: lets the "Not useful?" links name the PR (decision #53). */
  isPublic: boolean;
  /** From the event payload, not an input: AI explanations are sent only when this is 'public' (decision #78). */
  visibility: 'public' | 'private' | 'unknown';
  aiExplanations: boolean;
  summaryPath?: string;
  /** From the `timeout-seconds`, `max-memory-mb` and `max-file-size-kb` inputs, when set. */
  limits: { timeoutMs?: number; maxMemoryMb?: number; maxFileBytes?: number };
};

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`missing environment variable ${name}`);
  return value;
}

/**
 * The PR comes from the event file GitHub writes, not from inputs a workflow could get wrong.
 * A PR whose head repo isn't this repo is from a fork: on `pull_request` its token is read-only.
 */
function readInputs(): Inputs {
  const event = JSON.parse(readFileSync(required('GITHUB_EVENT_PATH'), 'utf8')) as {
    pull_request?: { number: number; head: { repo: { full_name: string } | null } };
    repository?: { private?: boolean };
  };
  if (event.pull_request === undefined) throw new Error('DiffWatch runs on pull_request events only');
  const repository = required('GITHUB_REPOSITORY');
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  return {
    repoDir: required('DIFFWATCH_REPO_DIR'),
    base: required('DIFFWATCH_BASE'),
    head: required('DIFFWATCH_HEAD'),
    pullNumber: event.pull_request.number,
    repository,
    apiUrl: process.env.GITHUB_API_URL ?? 'https://api.github.com',
    token: required('DIFFWATCH_TOKEN'),
    failOnBreaking: process.env.DIFFWATCH_FAIL_ON_BREAKING === 'true',
    readOnly: event.pull_request.head.repo?.full_name !== repository,
    isPublic: event.repository?.private === false,
    visibility: event.repository?.private === false ? 'public' : event.repository?.private === true ? 'private' : 'unknown',
    aiExplanations: process.env.DIFFWATCH_AI_EXPLANATIONS === 'true',
    ...(summaryPath ? { summaryPath } : {}),
    limits: {
      ...(optionalNumber('DIFFWATCH_TIMEOUT_SECONDS') === undefined ? {} : { timeoutMs: optionalNumber('DIFFWATCH_TIMEOUT_SECONDS')! * 1000 }),
      ...(optionalNumber('DIFFWATCH_MAX_MEMORY_MB') === undefined ? {} : { maxMemoryMb: optionalNumber('DIFFWATCH_MAX_MEMORY_MB')! }),
      ...(optionalNumber('DIFFWATCH_MAX_FILE_KB') === undefined ? {} : { maxFileBytes: Math.floor(optionalNumber('DIFFWATCH_MAX_FILE_KB')! * 1024) }),
    },
  };
}

/** An optional numeric input; empty means "use the default", anything else must be above 0. */
function optionalNumber(name: string): number | undefined {
  const value = process.env[name];
  if (value === undefined || value === '') return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${name} must be a number above 0 (got '${value}')`);
  return number;
}

async function main(): Promise<void> {
  const inputs = readInputs();
  // The key is taken out of the environment before the analysis runs, and kept only in this variable.
  const apiKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  // In a worker with time and memory limits (decision #61): a huge PR yields an incomplete report, not a hung job.
  const report = await analyzeIsolated({
    repo: inputs.repoDir,
    base: inputs.base,
    head: inputs.head,
    showMentions: false,
    showCovered: false,
    limits: inputs.limits,
  });
  let text = formatText(report);
  if (inputs.aiExplanations) {
    // Opt-in. No key (fork PRs get no secrets), a private repo, or any failure: the report's own wording.
    const provider = apiKey === undefined || apiKey === '' ? undefined : anthropicProvider({ apiKey });
    const outcome = await explainOrFallback(report, { visibility: inputs.visibility, provider });
    if (outcome.notSent !== undefined) console.log(`DiffWatch: AI explanations not requested from a provider (${outcome.notSent}).`);
    if (outcome.failed !== undefined) console.log(workflowCommand('warning', `DiffWatch: AI explanations failed (${outcome.failed}); the report's own wording is used.`));
    const section = formatOutcome(outcome);
    if (section !== '') text = `${text.trimEnd()}\n\n${section}\n`;
  }
  // The job summary has room for the whole report, and works even with a read-only token.
  if (inputs.summaryPath) appendFileSync(inputs.summaryPath, `${text}\n`);
  if (inputs.readOnly) {
    console.log(workflowCommand('notice', 'PR from a fork: the token is read-only, so the report is in the job summary only (no Check Run or comment).'));
  }
  const api = gitHubApi({ apiUrl: inputs.apiUrl, repository: inputs.repository, pullNumber: inputs.pullNumber, token: inputs.token });
  const result = await publish(report, text, {
    headSha: report.head.sha,
    failOnBreaking: inputs.failOnBreaking,
    readOnly: inputs.readOnly,
    ...(inputs.isPublic ? { source: { repository: inputs.repository, pullNumber: inputs.pullNumber } } : {}),
  }, api);
  for (const warning of result.warnings) console.log(workflowCommand('warning', `DiffWatch: ${warning} The full report is in the job summary.`));
  console.log(`DiffWatch: ${report.summary.breaking} breaking, ${report.summary.possiblyBreaking} possibly breaking, ${report.summary.nonBreaking} non-breaking; check run ${result.checkRun ? 'posted' : 'skipped'}, comment ${result.comment}.`);
  if (keepGate(report, inputs.failOnBreaking, result)) {
    console.log(workflowCommand('error', 'DiffWatch: breaking change found and fail-on-breaking is on, but no Check Run could carry it, so this job fails instead.'));
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.log(workflowCommand('error', `DiffWatch: ${error instanceof Error ? error.message : String(error)}`));
  process.exitCode = 1;
});
