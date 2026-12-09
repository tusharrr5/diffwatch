// The static site (decision #77): report text is escaped, every number links to a raw result file
// that exists, and the built pages load nothing from another site.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain .mjs module without types
import { escapeHtml, findingHtml, num, rawLink } from '../site/render.mjs';

describe('site rendering', () => {
  it('escapes code from analyzed repositories', () => {
    expect(escapeHtml(`<script>alert("x")</script>&'`)).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;');
    const html = findingHtml({
      id: 'a.ts#<img src=x onerror=alert(1)>', severity: 'breaking', visibility: 'public', changes: [{ severity: 'breaking', detail: '<b>' }],
      export: { kind: 'function', status: 'modified', baseSignature: '() => "</code><script>"' },
      consumers: [{ file: '"><svg onload=1>.ts', path: [{ file: 'x.ts', name: '<i>', role: 'origin' }] }], tests: [],
    });
    expect(html).not.toMatch(/<(script|img|svg|b|i)[\s>]/);
  });

  it('a number is a link to its raw source', () => {
    expect(num(0.97796, 'bench/results/x.json')).toBe(`<a class="num" href="${rawLink('bench/results/x.json')}" title="raw result: bench/results/x.json">0.978</a>`);
  });

  it('the built index links every number to a raw file in this repository, and loads nothing external', () => {
    execFileSync('node', ['site/build.mjs']);
    const index = readFileSync('site/dist/index.html', 'utf8');
    const sources = [...index.matchAll(/class="num" href="https:\/\/github\.com\/tusharrr5\/diffwatch\/blob\/main\/([^"]+)"/g)].map((m) => m[1]!);
    expect(sources.length).toBeGreaterThan(10);
    for (const source of new Set(sources)) expect(existsSync(source), source).toBe(true);
    expect(index).not.toMatch(/<script|src="http|href="http[^"]*\.css/);
  });
});
