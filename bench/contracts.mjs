// Q3b of docs/BENCHMARK_METHODOLOGY.md: contract classification on INJECTED changes to real code.
// Takes: a set name (default heldout3). For a deterministic sample of exported functions in each
// repo, it writes one synthetic commit per edit (git plumbing only: no checkout, nothing run) and
// asks DiffWatch to classify it. Returns: bench/results/contracts-<set>.json and a summary on stdout.
// The truth comes from the edit itself (adding a required parameter breaks callers), so no labeler is needed.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isCodeFile, isTestFile } from '../dist/git/categorize.js';
import { loadSet } from './sets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = process.env.DIFFWATCH_CLI ?? posix.join(HERE, '..', 'dist', 'cli.js');
const PER_REPO = 10;
const CUTOFF = '2026-12-01';

/**
 * Each edit and the severity it must get. "Body-only" must not be called breaking or possibly
 * breaking; DiffWatch may report it as a non-breaking finding or not at all.
 */
const EDITS = {
  'add-required-param': { expect: 'breaking' },
  'add-optional-param': { expect: 'non-breaking' },
  'remove-export': { expect: 'breaking' },
  'rename-export': { expect: 'breaking' },
  'body-only': { expect: 'not-breaking' },
};

function git(repo, args, options = {}) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 2 ** 30, ...options });
}

/** The same tip rule as Q1: last first-parent commit before the cutoff. */
function tipOf(repo) {
  let branch = 'HEAD';
  try { branch = git(repo, ['rev-parse', '--verify', '-q', 'origin/HEAD']).trim(); } catch { /* use HEAD */ }
  return git(repo, ['rev-list', '-1', '--first-parent', `--before=${CUTOFF}T23:59:59Z`, branch]).trim();
}

/**
 * Candidates: top-level `export function name(...) { ... }` in non-test source files, not overloaded,
 * every parameter a plain required one (so a parameter can be appended without a type error).
 */
function candidates(repo, tip) {
  const files = git(repo, ['ls-tree', '-r', '--name-only', tip]).split('\n')
    .filter((p) => p && isCodeFile(p) && /\.(ts|tsx|mts|cts)$/.test(p) && !p.endsWith('.d.ts') && !isTestFile(p) && !p.split('/').includes('node_modules'))
    .sort();
  const found = [];
  for (const path of files) {
    const text = git(repo, ['show', `${tip}:${path}`]);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const names = new Map();
    for (const s of source.statements) if (ts.isFunctionDeclaration(s) && s.name) names.set(s.name.text, (names.get(s.name.text) ?? 0) + 1);
    for (const s of source.statements) {
      if (!ts.isFunctionDeclaration(s) || !s.name || !s.body) continue;
      const exported = s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) && !s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if (!exported || names.get(s.name.text) !== 1) continue;
      if (s.parameters.some((p) => p.questionToken || p.initializer || p.dotDotDotToken)) continue;
      found.push({ path, name: s.name.text, text, node: s, source });
    }
  }
  return found;
}

/** Every k-th candidate, k = floor(n / PER_REPO): spread over the repo, the same on every run. */
function sample(list) {
  if (list.length <= PER_REPO) return list;
  const step = Math.floor(list.length / PER_REPO);
  return Array.from({ length: PER_REPO }, (_, i) => list[i * step]);
}

/** The file's text after one edit. Positions come from the parsed declaration. */
function applyEdit(c, edit) {
  const { node, source, text } = c;
  const at = (pos, insert) => text.slice(0, pos) + insert + text.slice(pos);
  const params = node.parameters;
  const closeParen = params.length > 0 ? params.end : node.getChildren(source).find((n) => n.kind === ts.SyntaxKind.OpenParenToken).end;
  const comma = params.length > 0 ? ', ' : '';
  switch (edit) {
    case 'add-required-param': return at(closeParen, `${comma}__dwInjected: string`);
    case 'add-optional-param': return at(closeParen, `${comma}__dwInjected?: string`);
    case 'remove-export': {
      const keyword = node.modifiers.find((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      return text.slice(0, keyword.getStart(source)) + text.slice(keyword.end).replace(/^\s+/, '');
    }
    case 'rename-export': return text.slice(0, node.name.getStart(source)) + `${c.name}Renamed` + text.slice(node.name.end);
    case 'body-only': return at(node.body.getStart(source) + 1, '\n  void 0;');
  }
}

/** A commit on top of `tip` with one file replaced, made with plumbing in a temporary index. */
function syntheticCommit(repo, tip, path, newText) {
  const dir = mkdtempSync(join(tmpdir(), 'dw-q3b-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
  try {
    git(repo, ['read-tree', tip], { env });
    const blob = git(repo, ['hash-object', '-w', '--stdin'], { input: newText }).trim();
    const mode = git(repo, ['ls-tree', tip, '--', path]).split(' ')[0];
    git(repo, ['update-index', '--cacheinfo', `${mode},${blob},${path}`], { env });
    const tree = git(repo, ['write-tree'], { env }).trim();
    const identity = { ...process.env, GIT_AUTHOR_NAME: 'q3b', GIT_AUTHOR_EMAIL: 'q3b@invalid', GIT_COMMITTER_NAME: 'q3b', GIT_COMMITTER_EMAIL: 'q3b@invalid', GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z' };
    return git(repo, ['commit-tree', tree, '-p', tip, '-m', 'q3b injected edit'], { env: identity }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function analyze(repo, base, head) {
  const r = spawnSync('node', [CLI, 'analyze', '--repo', repo, '--base', base, '--head', head, '--json'], { encoding: 'utf8', maxBuffer: 2 ** 30 });
  if (r.status !== 0 && r.status !== 3) throw new Error(`diffwatch exit ${r.status}: ${r.stderr.slice(0, 300)}`);
  return JSON.parse(r.stdout);
}

/** What DiffWatch said about the function: its finding's severity, or 'none'. */
function verdictOf(report, path, name) {
  const finding = report.findings.find((f) => f.id === `${path}#${name}`);
  return { severity: finding?.severity ?? 'none', rules: finding?.changes.map((c) => c.rule) ?? [], status: finding?.export.status, incomplete: report.incomplete !== undefined };
}

function correct(expect, severity) {
  if (expect === 'not-breaking') return severity === 'non-breaking' || severity === 'none';
  return severity === expect;
}

const setName = process.argv[2] ?? 'heldout3';
const results = { set: setName, cli: process.env.DIFFWATCH_CLI ?? 'dist/cli.js', perRepo: PER_REPO, repos: [] };
for (const entry of loadSet(setName)) {
  const repo = posix.join(HERE, entry.path);
  const tip = tipOf(repo);
  const all = candidates(repo, tip);
  const chosen = sample(all);
  console.error(`${entry.name}: ${all.length} candidates, ${chosen.length} sampled`);
  const cases = [];
  for (const c of chosen) {
    for (const [edit, { expect }] of Object.entries(EDITS)) {
      const head = syntheticCommit(repo, tip, c.path, applyEdit(c, edit));
      const verdict = verdictOf(analyze(repo, tip, head), c.path, c.name);
      cases.push({ file: c.path, name: c.name, edit, expect, ...verdict, correct: correct(expect, verdict.severity) });
    }
  }
  results.repos.push({ name: entry.name, tip, candidates: all.length, cases });
}

const byEdit = {};
for (const c of results.repos.flatMap((r) => r.cases)) {
  const row = (byEdit[c.edit] ??= { cases: 0, correct: 0, got: {} });
  row.cases++;
  if (c.correct) row.correct++;
  row.got[c.severity] = (row.got[c.severity] ?? 0) + 1;
}
results.byEdit = byEdit;
mkdirSync(posix.join(HERE, 'results'), { recursive: true });
writeFileSync(posix.join(HERE, 'results', `contracts-${setName}${process.env.RESULT_SUFFIX ?? ''}.json`), JSON.stringify(results, null, 2) + '\n');
for (const [edit, row] of Object.entries(byEdit)) console.log(`${edit}: ${row.correct}/${row.cases} correct ${JSON.stringify(row.got)}`);
