#!/usr/bin/env node
// Command-line entry point: `diffwatch analyze --repo <path> --base <ref> --head <ref> [--json]`.
// Takes: command-line flags. Prints: the report as text (default) or JSON.
// Exit codes: 0 = report printed, 2 = could not analyze (bad repo path, unknown ref, ...).
import { resolve } from 'node:path';
import { Command } from 'commander';
import { analyze } from './analyze.js';
import { formatJson } from './report/json.js';
import { formatText } from './report/text.js';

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
  .action((options: { repo: string; base: string; head: string; json?: boolean; showMentions?: boolean; showHidden?: boolean }) => {
    try {
      const showHidden = options.showHidden === true;
      const report = analyze({
        repo: resolve(options.repo),
        base: options.base,
        head: options.head,
        showMentions: showHidden || options.showMentions === true,
        showCovered: showHidden,
      });
      process.stdout.write(options.json ? formatJson(report) : formatText(report));
    } catch (error) {
      // Git errors carry git's own message, which is usually the most useful thing to show.
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`diffwatch: ${message.trim()}\n`);
      process.exitCode = 2;
    }
  });

program.parse();
