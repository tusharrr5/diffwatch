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

const galleryList = gallery.entries.map((entry) => `<li><a href="gallery/${e(entry.id)}.html">${e(entry.repo)}</a>: ${e(entry.subject)} <small>(${e(entry.summary.breaking)} breaking, ${e(entry.license.spdx)})</small></li>`).join('\n');
const fl = 'bench/results/filelevel-heldout3.json';

writeFileSync('site/dist/index.html', page('DiffWatch', `<h1>DiffWatch</h1>
<p class="lead">For a pull request in a TypeScript or JavaScript repository, DiffWatch reports which exported functions, types and classes changed their contract, which files use them (with the import path that connects them), and which tests to run. It reads the code through git and never runs it. Same input, same output.</p>

<h2>What a finding looks like</h2>
<p>Each finding names the changed export, the before and after signature, whether the change is breaking, every affected file with its dependency path, and how sure DiffWatch is that the file really uses the export (confirmed, re-exports it, may use it, unknown). See the <a href="#gallery">gallery</a>.</p>

<h2>How accurate is it?</h2>
<p>Measured against the TypeScript compiler's own reference search, on repositories chosen and registered before DiffWatch was run on them. <a href="${e(rawLink('docs/BENCHMARK_METHODOLOGY.md'))}">Methodology</a> · <a href="${e(rawLink('docs/BENCHMARK_RESULTS.md'))}">all results, including the failures</a>. Every number below links to the raw result it comes from.</p>
${resultsTable(h3, h2, dev)}
<p>On the same <code>heldout3</code> commits, file-level dependency tools (madge, dependency-cruiser) reach precision ${num(fileLevel.madge.precision, fl)} and recall ${num(fileLevel.madge.recall, fl)}: they list every file that imports the changed file, used or not.</p>

<h2>What it can't see</h2>
<ul>
<li><code>import()</code> and <code>require()</code> with computed paths, and non-code files (CSS, JSON, <code>.env</code>): reported as blind spots, never silently skipped.</li>
<li><code>module.exports</code> and <code>export =</code> are not compared (reported as blind spots); global augmentations (<code>declare global</code>) are not traced.</li>
<li>Changes to <code>package.json</code>, lockfiles and <code>tsconfig</code> are reported as global impact.</li>
<li>Uses across workspace packages are traced, but were not measured: the reference oracle can't resolve them without installing dependencies.</li>
<li>It doesn't know what your code does at runtime; a non-breaking signature can still change behaviour.</li>
</ul>

<h2 id="gallery">Gallery</h2>
<p>Recorded reports on public pull requests. Picked by a rule fixed before any output was seen: ${e(gallery.rule)}</p>
<ul>
${galleryList}
</ul>

<h2>Use it</h2>
<p>As a GitHub Action (see the <a href="${REPO_URL}#readme">README</a> for permissions and inputs): <code>uses: tusharrr5/diffwatch@v0</code>. Or on the command line: <code>diffwatch analyze --repo . --base main --head HEAD</code>.</p>
<p>A GitHub App is built and tested locally but not yet registered or hosted.</p>
`));

console.log(`site/dist: index.html and ${gallery.entries.length} gallery pages`);
