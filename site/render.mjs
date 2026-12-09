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

export function page(title, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'">
<title>${e(title)}</title>
<link rel="stylesheet" href="${title === 'DiffWatch' ? '' : '../'}style.css">
</head>
<body>
<main>
${body}
</main>
<footer><p>Built from recorded results in <a href="${REPO_URL}">the repository</a>. No tracking, no scripts. MIT licensed.</p></footer>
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
const USAGE = { undefined: 'uses it (confirmed)', 're-exports': 're-exports it, no use here', potential: 'may use it', 'whole-module': 'may use it (whole module)', unresolved: 'use unknown' };

function pathText(path) {
  return path.map((step) => `<code>${e(step.file)}</code>${step.name ? ` (${e(step.name)})` : ''}`).join(' → ');
}

export function findingHtml(finding, maxConsumers = 25) {
  const x = finding.export;
  const changes = finding.changes.map((c) => `<li><strong>${e(c.severity)}:</strong> ${e(c.detail)}</li>`).join('');
  const consumers = finding.consumers.slice(0, maxConsumers).map((c) => `<li><code>${e(c.file)}</code>, ${e(USAGE[c.usage])}<br><small>${pathText(c.path)}</small></li>`).join('');
  const more = finding.consumers.length > maxConsumers ? `<li>… and ${finding.consumers.length - maxConsumers} more (all in the recorded JSON)</li>` : '';
  const tests = finding.tests.slice(0, 10).map((t) => `<li><code>${e(t.file)}</code> (distance ${e(t.distance)})</li>`).join('');
  return `<section class="finding ${e(finding.severity)}">
<h3><span class="badge">${e(SEVERITY[finding.severity])}</span> <code>${e(finding.id)}</code> <small>${e(x.kind)}, ${e(x.status)}, ${e(finding.visibility)} API</small></h3>
${x.baseSignature ? `<p>before:</p><pre class="sig"><code>${e(x.baseSignature)}</code></pre>` : ''}${x.headSignature ? `<p>after:</p><pre class="sig"><code>${e(x.headSignature)}</code></pre>` : ''}
<ul>${changes}</ul>
<h4>Affected files (${e(finding.consumers.length)})</h4>
<ul>${consumers || '<li>none found</li>'}${more}</ul>
<h4>Tests to run (${e(finding.tests.length)})</h4>
<ul>${tests || '<li>no test reaches it</li>'}</ul>
</section>`;
}

export function reportPage(entry, recorded) {
  const r = recorded.report;
  const blind = r.untraced.length + r.globalImpact.length;
  const findings = r.findings.map((f) => findingHtml(f)).join('\n');
  return page(`DiffWatch on ${entry.repo}`, `<p><a href="../index.html">← DiffWatch</a></p>
<h1>${e(entry.repo)}: ${e(entry.subject)}</h1>
<p><a href="${e(entry.url)}">${e(entry.url)}</a> · code licensed ${e(entry.license.spdx)}${entry.license.file ? ` (<code>${e(entry.license.file)}</code> in the repository)` : ''} · <code>${e(entry.parent.slice(0, 7))}</code> → <code>${e(entry.commit.slice(0, 7))}</code></p>
${entry.incomplete ? '<p class="warn"><strong>Incomplete analysis:</strong> a resource limit was hit; the report says which.</p>' : ''}
<p>${e(r.summary.breaking)} breaking · ${e(r.summary.possiblyBreaking)} possibly breaking · ${e(r.summary.nonBreaking)} non-breaking (not shown) · ${e(r.summary.filesChanged)} files changed · ${e(blind)} blind spots or global-impact files</p>
<p class="note">Recorded output of DiffWatch build <code>${e(entry.build)}</code>, not hand-edited. Non-breaking findings are left out of this page; the full report's SHA-256 is <code>${e(recorded.fullSha256)}</code>. Regenerate it with <code>diffwatch analyze --repo &lt;clone&gt; --base ${e(entry.parent)} --head ${e(entry.commit)} --json</code>. Source: <a href="${e(rawLink(`site/reports/${entry.id}.json`))}">recorded JSON</a>.</p>
${findings}`);
}
