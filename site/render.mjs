// HTML rendering for the static site (decision #77). Takes: recorded reports and benchmark summaries.
// Returns: HTML strings. Pure functions, no I/O, so the escaping and the links are unit-tested.
// Every value from a report is escaped: reports quote code from other people's repositories.

export const REPO_URL = 'https://github.com/tusharrr5/diffwatch';
export const rawLink = (path) => `${REPO_URL}/blob/main/${path}`;

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
const e = escapeHtml;

/** A number shown on the site is always a link to the raw file it was read from. */
export function num(value, source, digits = 3) {
  const text = typeof value === 'number' ? (Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(digits)) : String(value);
  return `<a class="num" href="${e(rawLink(source))}" title="raw result: ${e(source)}">${e(text)}</a>`;
}
const pct = (value, source) => num(`${(value * 100).toFixed(1)}%`, source);
const range = (ci, source) => `[${num(ci[0], source)}, ${num(ci[1], source)}]`;

const NAV = [['index.html#use', 'Install'], ['index.html#gallery', 'Explorer'], ['index.html#risk', 'Risk'], ['index.html#accuracy', 'Accuracy'], ['index.html#limits', 'Limits'], ['index.html#privacy', 'Privacy']];

/** One page. `prefix` is '' for the index and '../' for pages one folder down. No script runs on any page. */
export function page(title, body, prefix = '') {
  const nav = NAV.map(([href, label]) => `<a href="${prefix}${href}">${label}</a>`).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="description" content="DiffWatch reports what a TypeScript pull request could break: changed exported contracts, the files that use them with the import path as evidence, and the tests to run.">
<title>${e(title)}</title>
<link rel="stylesheet" href="${prefix}style.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header><nav aria-label="Site"><a class="brand" href="${prefix}index.html">DiffWatch</a>${nav}</nav></header>
<main id="main">
${body}
</main>
<footer><p>Built from recorded results in <a href="${REPO_URL}">the repository</a>. No tracking, no cookies, no scripts. MIT licensed.</p></footer>
</body>
</html>
`;
}

export function resultsTable(h3, h2, dev) {
  const s3 = 'bench/results/summary-consumers-heldout3.json';
  const s2 = 'bench/results/summary-consumers-heldout2.json';
  const sd = 'bench/results/summary-consumers-dev-after72.json';
  return `<table>
<thead><tr><th>Set</th><th>Status</th><th>Precision</th><th>Recall</th><th>Coverage</th><th>Verdict (registered rule)</th></tr></thead>
<tbody>
<tr><td>Final held-out (<code>heldout3</code>), 6 repos, 60 commits</td><td>unseen, frozen build</td><td>${num(h3.micro.precision, s3)} ${range(h3.micro.precisionCI, s3)}</td><td>${num(h3.micro.recall, s3)} ${range(h3.micro.recallCI, s3)}</td><td>${pct(h3.micro.coverage, s3)}</td><td>holds up, but only ${pct(h3.micro.coverage, s3)} of claims could be judged; if every unjudged claim were wrong, precision would be ${num(h3.bounds.allUnjudgedWrong, s3)}</td></tr>
<tr><td>Earlier held-out (<code>heldout2</code>), 6 repos, 60 commits</td><td>unseen, frozen build</td><td>${num(h2.micro.precision, s2)} ${range(h2.micro.precisionCI, s2)}</td><td>${num(h2.micro.recall, s2)} ${range(h2.micro.recallCI, s2)}</td><td>${pct(h2.micro.coverage, s2)}</td><td><strong>does not hold up</strong></td></tr>
<tr><td>Development set (ky, zod, hono)</td><td>development data: DiffWatch was improved on it</td><td>${num(dev.micro.precision, sd)}</td><td>${num(dev.micro.recall, sd)}</td><td>${pct(dev.micro.coverage, sd)}</td><td>not evidence</td></tr>
</tbody>
</table>`;
}

const SEVERITY = { breaking: 'BREAKING', 'possibly-breaking': 'POSSIBLY BREAKING', 'non-breaking': 'non-breaking' };
/** The report's usage labels, grouped for the filter. A missing label means the use was confirmed. */
export const USAGE_GROUP = { undefined: 'confirmed', 're-exports': 'reexport', potential: 'potential', 'whole-module': 'potential', unresolved: 'unknown' };
const GROUP_LABEL = { confirmed: 'uses it (confirmed)', reexport: 're-exports it, no use here', potential: 'may use it', unknown: 'use unknown' };
const ROLE = { origin: 'defines it', barrel: 're-exports it', importer: 'imports it' };

/** A dependency path as numbered steps: which file, what it does with the export, and the import text. */
export function pathSteps(path) {
  return `<ol class="path">${path.map((step) => `<li><code>${e(step.file)}</code> ${e(ROLE[step.role] ?? step.role ?? '')}${step.name ? ` as <code>${e(step.name)}</code>` : ''}${step.specifier ? ` from <code>${e(step.specifier)}</code>` : ''}</li>`).join('')}</ol>`;
}

function consumerHtml(c) {
  const group = USAGE_GROUP[c.usage] ?? 'unknown';
  const updated = c.status === 'updated-in-pr' ? ' <span class="tag">changed in this PR</span>' : '';
  return `<li class="consumer" data-usage="${group}"><details><summary><code>${e(c.file)}</code>: ${e(GROUP_LABEL[group])}${updated}</summary>${pathSteps(c.path)}${c.usageDetail ? `<p class="note">${e(c.usageDetail)}</p>` : ''}</details></li>`;
}

export function findingHtml(finding, { maxConsumers = 200, open = false } = {}) {
  const x = finding.export;
  const changes = finding.changes.map((c) => `<li><strong>${e(c.severity)}:</strong> ${e(c.detail)}</li>`).join('');
  const consumers = finding.consumers.slice(0, maxConsumers).map(consumerHtml).join('');
  const more = finding.consumers.length > maxConsumers ? `<li>… and ${finding.consumers.length - maxConsumers} more (all in the recorded JSON)</li>` : '';
  const tests = finding.tests.slice(0, 10).map((t) => `<li><details><summary><code>${e(t.file)}</code> (distance ${e(t.distance)})</summary>${pathSteps(t.path ?? [])}</details></li>`).join('');
  return `<details class="finding ${e(finding.severity)}"${open ? ' open' : ''}>
<summary><span class="badge">${e(SEVERITY[finding.severity])}</span> <code>${e(finding.id)}</code> <small>${e(x.kind)}, ${e(x.status)}, ${e(finding.visibility)} API · ${e(finding.consumers.length)} affected, ${e(finding.tests.length)} tests</small></summary>
<h4>Contract change</h4>
<ul>${changes}</ul>
${x.baseSignature ? `<p>before:</p><pre class="sig"><code>${e(x.baseSignature)}</code></pre>` : ''}${x.headSignature ? `<p>after:</p><pre class="sig"><code>${e(x.headSignature)}</code></pre>` : ''}
<h4>Affected files (${e(finding.consumers.length)})</h4>
<ul class="consumers">${consumers || '<li>none found</li>'}${more}</ul>
<h4>Tests to run (${e(finding.tests.length)}, nearest first)</h4>
<ul>${tests || '<li>no test reaches it</li>'}</ul>
</details>`;
}

/** Radio buttons that filter affected files by usage, with CSS only (style.css, :has). */
export function filterBar(findings) {
  const counts = { confirmed: 0, reexport: 0, potential: 0, unknown: 0 };
  for (const f of findings) for (const c of f.consumers) counts[USAGE_GROUP[c.usage] ?? 'unknown'] += 1;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const option = (id, label, n, checked = false) => `<input type="radio" name="usage" id="u-${id}"${checked ? ' checked' : ''}><label for="u-${id}">${label} (${n})</label>`;
  return `<fieldset class="filter"><legend>Show affected files</legend>${option('all', 'all', total, true)}${option('confirmed', 'confirmed use', counts.confirmed)}${option('reexport', 're-exports only', counts.reexport)}${option('potential', 'may use', counts.potential)}${option('unknown', 'unknown', counts.unknown)}</fieldset>`;
}

export function reportPage(entry, recorded) {
  const r = recorded.report;
  const blind = r.untraced.length + r.globalImpact.length;
  const findings = r.findings.map((f, i) => findingHtml(f, { open: i === 0 })).join('\n');
  return page(`DiffWatch on ${entry.repo}`, `<p><a href="../index.html#gallery">← all examples</a></p>
<h1>${e(entry.repo)}: ${e(entry.subject)}</h1>
<p><a href="${e(entry.url)}">${e(entry.url)}</a> · code licensed ${e(entry.license.spdx)}${entry.license.file ? ` (<code>${e(entry.license.file)}</code> in the repository)` : ''} · <code>${e(entry.parent.slice(0, 7))}</code> → <code>${e(entry.commit.slice(0, 7))}</code></p>
${entry.incomplete ? '<p class="warn"><strong>Incomplete analysis:</strong> a resource limit was hit; the report says which.</p>' : ''}
<p>${e(r.summary.breaking)} breaking · ${e(r.summary.possiblyBreaking)} possibly breaking · ${e(r.summary.nonBreaking)} non-breaking (not shown) · ${e(r.summary.filesChanged)} files changed · ${e(blind)} blind spots or global-impact files</p>
<p class="note">Recorded output of DiffWatch build <code>${e(entry.build)}</code>, not hand-edited. Non-breaking findings are left out of this page; the full report's SHA-256 is <code>${e(recorded.fullSha256)}</code>. Regenerate it with <code>diffwatch analyze --repo &lt;clone&gt; --base ${e(entry.parent)} --head ${e(entry.commit)} --json</code>. Source: <a href="${e(rawLink(`site/reports/${entry.id}.json`))}">recorded JSON</a>.</p>
<p>Open a finding to see the contract change, every affected file and the tests to run. Open a file to see the import path that connects it to the change, step by step.</p>
${filterBar(r.findings)}
${findings}`, '../');
}
