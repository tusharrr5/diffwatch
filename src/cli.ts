#!/usr/bin/env node
// Command-line entry point: `diffwatch analyze --repo <path> --base <ref> --head <ref> [--json]`
// and `diffwatch surface --repo <path> [--ref <ref>] [--json]`.
// Takes: command-line flags. Prints: the report as text (default) or JSON.
// Exit codes: 0 = report printed, 2 = could not analyze (bad repo path, unknown ref, ...),
// 3 = report printed but INCOMPLETE: a resource limit was hit, so findings may be missing (decision #61).
import { resolve } from 'node:path';
import { Command } from 'commander';
import { analyzeIsolated } from './isolated.js';
import { DEFAULT_LIMITS } from './limits.js';
import { formatJson } from './report/json.js';
import { formatText } from './report/text.js';
import { assessRisk, formatRisk } from './risk/assess.js';
import { formatSurfaceText } from './report/surfaceText.js';
import { analyzeSurface } from './surface.js';

const program = new Command()
  .name('diffwatch')
  .description('Report what a TypeScript change could break, with evidence.');

program
  .command('analyze')
  .description('Compare two git refs of a local repo (read-only: nothing is checked out or run)')
  .requiredOption('--repo <path>', 'path to the git repository to analyze')
  .requiredOption('--base <ref>', 'the ref before the change (branch, tag or SHA)')
  .requiredOption('--head <ref>', 'the ref after the change')
  .option('--json', 'print the report as JSON')
  .option('--show-mentions', 'also report exports that only name a changed type in their own types')
  .option('--show-hidden', 'report every hidden finding in full (mention-only and covered ones)')
  .option('--timeout <seconds>', 'stop the analysis after this long', String(DEFAULT_LIMITS.timeoutMs / 1000))
  .option('--max-memory <mb>', 'stop the analysis if its heap grows past this (the process as a whole uses about 300 MB more)', String(DEFAULT_LIMITS.maxMemoryMb))
  .option('--max-file-size <kb>', 'do not parse code files larger than this', String(DEFAULT_LIMITS.maxFileBytes / 1024))
  .option('--risk', 'add a review-risk heuristic: change size and spread, reach, tests, file history (not a probability)')
  .action(async (options: AnalyzeFlags) => {
    try {
      const showHidden = options.showHidden === true;
      const report = await analyzeIsolated({
        repo: resolve(options.repo),
        base: options.base,
        head: options.head,
        showMentions: showHidden || options.showMentions === true,
        showCovered: showHidden,
        limits: {
          timeoutMs: positive(options.timeout, '--timeout') * 1000,
          maxMemoryMb: positive(options.maxMemory, '--max-memory'),
          maxFileBytes: Math.floor(positive(options.maxFileSize, '--max-file-size') * 1024),
        },
      });
      // Risk reads git history in this process (read-only); the analysis itself ran isolated.
      if (options.risk === true) report.risk = assessRisk(resolve(options.repo), report);
      const text = report.risk === undefined ? formatText(report) : `${formatText(report).trimEnd()}\n\n${formatRisk(report.risk)}\n`;
      process.stdout.write(options.json ? formatJson(report) : text);
      if (report.incomplete !== undefined) process.exitCode = 3;
    } catch (error) {
      fail(error);
    }
  });

type AnalyzeFlags = {
  repo: string;
  base: string;
  head: string;
  json?: boolean;
  showMentions?: boolean;
  showHidden?: boolean;
  risk?: boolean;
  timeout: string;
  maxMemory: string;
  maxFileSize: string;
};

/** A flag that must be a number above zero; anything else is a usage error (exit 2). */
function positive(value: string, flag: string): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${flag} must be a number above 0 (got '${value}')`);
  return number;
}

program
  .command('surface')
  .description("List what each package publishes, mapped to source files: checks DiffWatch's public/internal labels")
  .requiredOption('--repo <path>', 'path to the git repository')
  .option('--ref <ref>', 'the ref to read', 'HEAD')
  .option('--json', 'print the report as JSON')
  .action((options: { repo: string; ref: string; json?: boolean }) => {
    try {
      const report = analyzeSurface({ repo: resolve(options.repo), ref: options.ref });
      process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatSurfaceText(report));
    } catch (error) {
      fail(error);
    }
  });

/** Git errors carry git's own message, which is usually the most useful thing to show. */
function fail(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`diffwatch: ${message.trim()}\n`);
  process.exitCode = 2;
}

await program.parseAsync();
