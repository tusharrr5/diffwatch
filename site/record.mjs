// Records the gallery: for each heldout3 repo, the first commit of its frozen Q1 set whose report has a
// breaking finding with at least one affected file (rule fixed before any output was seen, decision #77).
// Takes: bench/results/consumers-heldout3.json and the clones in bench/repos/heldout3. Writes:
// site/gallery.json and site/reports/<id>.json. Reads git only; runs none of the repos' code.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CLI = process.env.DIFFWATCH_CLI ?? resolve('dist/cli.js');
const set = JSON.parse(readFileSync('bench/results/consumers-heldout3.json', 'utf8'));
const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 2 ** 28 });

// The license is read from the repository at the commit; only a few common ones are named, else "see repository".
function licenseAt(repo, sha) {
  const files = git(repo, ['ls-tree', '--name-only', sha]).split('\n').filter((f) => /^(license|licence|copying)(\.(md|txt))?$/i.test(f));
  if (files.length === 0) return { spdx: 'unknown', file: null };
  const text = git(repo, ['show', `${sha}:${files[0]}`]).slice(0, 2000);
  const spdx = /MIT License|Permission is hereby granted, free of charge/i.test(text) ? 'MIT'
    : /Apache License[\s\S]*Version 2\.0/i.test(text) ? 'Apache-2.0'
    : /BSD 3-Clause|Redistribution and use[\s\S]*Neither the name/i.test(text) ? 'BSD-3-Clause'
    : /ISC License/i.test(text) ? 'ISC' : 'see repository';
  return { spdx, file: files[0] };
}

mkdirSync('site/reports', { recursive: true });
const entries = [];
for (const repo of set.repos) {
  const dir = resolve('bench/repos/heldout3', repo.name.replace('/', '__'));
  for (const c of repo.commits) {
    let out;
    try {
      out = execFileSync('node', [CLI, 'analyze', '--repo', dir, '--base', c.parent, '--head', c.commit, '--json'], { encoding: 'utf8', maxBuffer: 2 ** 28, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (error) {
      out = error.stdout; // exit code 3: an incomplete report is still a report
    }
    const report = JSON.parse(out);
    if (!report.findings.some((f) => f.severity === 'breaking' && f.consumers.length > 0)) continue;
    const subject = git(dir, ['log', '-1', '--format=%s', c.commit]).trim();
    const pr = /\(#(\d+)\)\s*$/.exec(subject)?.[1];
    const id = `${repo.name.replace('/', '__')}-${c.commit.slice(0, 7)}`;
    // Kept: breaking and possibly-breaking findings in full, with every path. Non-breaking ones are
    // counted, not stored (they made the reports 13 MB); the hash lets anyone check a full rerun.
    const fullSha256 = createHash('sha256').update(out).digest('hex');
    const kept = { ...report, findings: report.findings.filter((f) => f.severity !== 'non-breaking') };
    const omitted = report.findings.length - kept.findings.length;
    writeFileSync(`site/reports/${id}.json`, `${JSON.stringify({ omittedNonBreaking: omitted, fullSha256, report: kept })}\n`);
    entries.push({
      id, repo: repo.name, commit: c.commit, parent: c.parent, subject,
      url: pr ? `https://github.com/${repo.name}/pull/${pr}` : `https://github.com/${repo.name}/commit/${c.commit}`,
      license: licenseAt(dir, c.commit),
      summary: report.summary, incomplete: report.incomplete !== undefined, omittedNonBreaking: omitted, fullSha256,
    });
    console.log(id, subject);
    break;
  }
}
const cli = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
writeFileSync('site/gallery.json', `${JSON.stringify({ reproduce: 'diffwatch analyze --repo <clone> --base <parent> --head <commit> --json; sha256 of stdout = fullSha256', rule: 'For each heldout3 repo, the first commit of its frozen Q1 set whose report has a breaking finding with at least one affected file.', build: cli, entries }, null, 2)}\n`);
