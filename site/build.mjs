// Builds the static site into site/dist from recorded files only: no network, no analysis, no git.
// Takes: site/gallery.json, site/reports/*.json, bench/results summaries. Writes: site/dist/*.html.
// Not deployed anywhere (decision #77): publishing it is Tushar's call.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { escapeHtml as e, num, page, rawLink, REPO_URL, reportPage, resultsTable } from './render.mjs';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const gallery = read('site/gallery.json');
const h3 = read('bench/results/summary-consumers-heldout3.json');
const h2 = read('bench/results/summary-consumers-heldout2.json');
const dev = read('bench/results/summary-consumers-dev-after72.json');
const fileLevel = read('bench/results/filelevel-heldout3.json').totals;

rmSync('site/dist', { recursive: true, force: true });
mkdirSync('site/dist/gallery', { recursive: true });
copyFileSync('site/style.css', 'site/dist/style.css');

for (const entry of gallery.entries) {
  const recorded = read(`site/reports/${entry.id}.json`);
  writeFileSync(`site/dist/gallery/${entry.id}.html`, reportPage({ ...entry, build: gallery.build }, recorded));
}

const fl = 'bench/results/filelevel-heldout3.json';
const s3 = 'bench/results/summary-consumers-heldout3.json';
const q3b = read('bench/results/contracts-heldout3.json');
const q3bSrc = 'bench/results/contracts-heldout3.json';
const q3bCases = q3b.repos.flatMap((r) => r.cases);
const q3bCorrect = q3bCases.filter((c) => c.correct).length;
const q3bIncomplete = q3bCases.filter((c) => c.incomplete).length;
const q6 = read('bench/results/risk-q6.json');
const q6Src = 'bench/results/risk-q6.json';
const risk = read('site/risk.json');

const galleryCards = gallery.entries.map((entry) => `<div><h3><a href="gallery/${e(entry.id)}.html">${e(entry.repo)}</a></h3><p>${e(entry.subject)}</p><p><small>${e(entry.summary.breaking)} breaking · ${e(entry.summary.filesChanged)} files changed · ${e(entry.license.spdx)}${entry.incomplete ? ' · <strong>incomplete analysis</strong>' : ''}</small></p></div>`).join('\n');

const riskRows = risk.entries.map(({ id, risk: r }) => {
  const entry = gallery.entries.find((g) => g.id === id);
  const factors = r.factors.filter((f) => f.points > 0).map((f) => `${e(f.signal)} +${e(f.points)}: ${e(f.evidence)}`).join('<br>');
  return `<tr><td><a href="gallery/${e(id)}.html">${e(entry.repo)}</a></td><td><strong>${e(r.level)}</strong> (${e(r.points)} points)</td><td><small>${factors || 'no signal above zero'}${r.floors.length > 0 ? `<br>${r.floors.map(e).join('<br>')}` : ''}</small></td></tr>`;
}).join('\n');
const level = (name) => `${num(q6.byLevel[name].n, q6Src)} changes, ${num(`${(q6.byLevel[name].rate * 100).toFixed(1)}%`, q6Src)} fixed later`;

writeFileSync('site/dist/index.html', page('DiffWatch', `<h1>DiffWatch</h1>
<p class="lead">Know what a TypeScript pull request could break before you merge it. DiffWatch finds the exported functions, types and classes whose contract changed, every file that uses them (with the import path that connects them as evidence) and the tests worth running.</p>
<p>It reads the code through git and never runs it: no install, no build, no test of the analyzed repository. Same input, same output. No AI decides anything: an optional AI layer may only reword findings the analysis produced.</p>

<div class="cards">
<div><h3>Contract changes</h3><p>Removed or renamed exports, changed parameters, return types and type shapes, compared with the TypeScript type checker and classed breaking, possibly breaking or non-breaking.</p></div>
<div><h3>Who is affected</h3><p>One import graph of the repository, through barrel files, re-exports and path aliases. Each file is labelled: confirmed use, re-export only, may use, or unknown.</p></div>
<div><h3>What to test</h3><p>Test files that reach the change through the graph, nearest first, each with its path.</p></div>
</div>

<h2 id="gallery">Explore real reports</h2>
<p>Recorded reports on public commits, picked by a rule fixed before any output was seen: ${e(gallery.rule)} Open one to expand findings, follow each dependency path step by step and filter affected files by how sure DiffWatch is that they use the change.</p>
<div class="cards">
${galleryCards}
</div>

<h2 id="use">Install and use</h2>
<h3>Command line</h3>
<p>Node 20 or later. DiffWatch is not on npm yet; run it from a clone:</p>
<pre class="block"><code>git clone https://github.com/tusharrr5/diffwatch.git
cd diffwatch
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
node dist/cli.js analyze --repo /path/to/your-repo --base main --head my-branch</code></pre>
<p><code>--json</code> for machine-readable output, <code>--risk</code> for the review-risk heuristic, <code>--explain</code> for a plain-words summary. Exit code 3 means a resource limit was hit and the report says it is incomplete.</p>
<h3>GitHub Action</h3>
<pre class="block"><code>name: DiffWatch
on:
  pull_request:
permissions:
  contents: read
  checks: write
  pull-requests: write
jobs:
  diffwatch:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: tusharrr5/diffwatch@v0</code></pre>
<p>Each pull request gets a Check Run and one comment, updated in place on every push. Pull requests from forks get the report in the job summary, since their token is read-only. Inputs and permissions: <a href="${REPO_URL}#readme">README</a>.</p>
<h3>GitHub App (self-hosted)</h3>
<p>A small server that receives pull request webhooks and posts the same Check Run and comment, reading files through the GitHub API with a token scoped to one repository. It is built and tested locally but not yet registered or hosted. To run your own: register an App from <a href="${e(rawLink('deploy/app-manifest.json'))}">the manifest</a> (contents read, checks write, pull requests write), then start it with Docker as described in <a href="${e(rawLink('docs/APP.md'))}">the App guide</a> and <a href="${e(rawLink('docs/DEPLOYMENT.md'))}">the deployment guide</a>.</p>

<h2 id="risk">Review risk</h2>
<p><code>--risk</code> adds points for size, spread, confirmed reach, untested breaks, and how often the changed files were fixed or churned in the 300 commits before the base. Bands: medium from 3 points, high from 6. A blind spot raises low to medium; an incomplete analysis is <em>unknown</em>. The gallery's commits:</p>
<div class="table-wrap"><table class="stack">
<thead><tr><th>Example</th><th>Level</th><th>Why</th></tr></thead>
<tbody>
${riskRows}
</tbody>
</table></div>
<p>Measured on ${num(q6.scored, q6Src)} zod and hono changes from before ${e(q6.before)}: changes ranked higher were more often fixed within ${e(q6.futureDays)} days (AUC ${num(q6.auc.points.value, q6Src)}, 95% interval [${num(q6.auc.points.ci[0], q6Src)}, ${num(q6.auc.points.ci[1], q6Src)}]; changed lines alone: ${num(q6.auc.linesOnly.value, q6Src)}). Low: ${level('low')}. Medium: ${level('medium')}. High: ${level('high')}. <strong>The score ranks; it is not a calibrated probability that a change causes a regression</strong>, and most changes land in medium.</p>

<h2 id="accuracy">How accurate is it?</h2>
<p>Affected files are measured against the TypeScript compiler's own reference search, on repositories chosen and registered before DiffWatch was run on them. <a href="${e(rawLink('docs/BENCHMARK_METHODOLOGY.md'))}">Methodology</a> · <a href="${e(rawLink('docs/BENCHMARK_RESULTS.md'))}">all results, including the failures</a>. Every number links to the raw result it comes from.</p>
<div class="table-wrap">${resultsTable(h3, h2, dev)}</div>
<p><strong>Read these numbers with their limits.</strong> On <code>heldout3</code> the reference could judge only ${num(`${(h3.micro.coverage * 100).toFixed(1)}%`, s3)} of DiffWatch's claims; ${num(h3.micro.unjudged, s3)} claims could not be judged (all of them imports across workspace packages, which the reference can't resolve without installing dependencies). The precision and recall above apply to the judged subset only.</p>
<p>Contract classification: ${num(q3bCorrect, q3bSrc)} of ${num(q3bCases.length, q3bSrc)} edits injected into functions in the same repositories were classified as expected (a required or optional parameter added, export removed or renamed, return type changed, body-only edit). This covers those simple function edits only, not types or classes; ${num(q3bIncomplete, q3bSrc)} of the analyses were incomplete (one repository vendors a very large file).</p>
<p>On the same <code>heldout3</code> commits, file-level dependency tools (madge, dependency-cruiser) reach precision ${num(fileLevel.madge.precision, fl)} and recall ${num(fileLevel.madge.recall, fl)}: they list every file that imports the changed file, used or not.</p>
<p>None of this proves that DiffWatch prevents regressions; it measures whether the files and contract changes it reports are the right ones.</p>

<h2 id="limits">Supported code and limits</h2>
<p>TypeScript and JavaScript (<code>.ts</code>, <code>.tsx</code>, <code>.mts</code>, <code>.cts</code>, <code>.js</code>, <code>.jsx</code>, <code>.mjs</code>, <code>.cjs</code>) in a git repository, including monorepos with workspace packages and tsconfig path aliases. No other language.</p>
<ul>
<li><code>import()</code> and <code>require()</code> with computed paths, and non-code files (CSS, JSON, <code>.env</code>): reported as blind spots, never silently skipped.</li>
<li>CommonJS exports (<code>module.exports</code>) and <code>export =</code> are not compared; they are reported as blind spots.</li>
<li>An export given a second name (<code>export { nullType as null }</code>) and then used through a namespace (<code>t.null</code>) can be missed: the namespace check looks only for the original name. This caused 16 real misses on <code>io-ts</code>.</li>
<li>Imports of an internal subpath of a workspace package that has no <code>exports</code> field (<code>slate/src/utils/deep-equal</code>) are not resolved. This caused 10 real misses on <code>slate</code>.</li>
<li>Declaration merging into a global interface (<code>declare global { interface X { … } }</code>) is not traced, and of an <code>export =</code> only the members of a merged namespace are compared.</li>
<li>Changes to <code>package.json</code>, lockfiles and <code>tsconfig</code> are reported as global impact rather than traced.</li>
<li>It doesn't know what your code does at runtime: a change with an unchanged signature can still change behaviour.</li>
</ul>

<h2 id="privacy">Privacy and security</h2>
<ul>
<li>The Action fetches your pull request's commits into an empty folder and reads them with git; nothing is checked out, installed or run, and nothing leaves the runner except the Check Run and the comment.</li>
<li>The self-hosted App reads files through the GitHub API with an installation token limited to the one repository, verifies every webhook signature, and runs each analysis in a child process with memory and time limits. Its threat model and audit are public: <a href="${e(rawLink('docs/THREAT_MODEL.md'))}">threat model</a>, <a href="${e(rawLink('docs/SECURITY_AUDIT.md'))}">security audit</a>.</li>
<li>AI explanations are off by default. When you turn them on with your own API key, only finding facts (names, signatures, file paths, counts) are sent, never file contents, and only for a public repository. Every AI sentence is checked against the findings and replaced with the report's own wording if it doesn't match.</li>
<li>This site has no scripts, cookies or trackers. To report a vulnerability, see <a href="${e(rawLink('SECURITY.md'))}">SECURITY.md</a>.</li>
</ul>
`));

console.log(`site/dist: index.html and ${gallery.entries.length} gallery pages`);
