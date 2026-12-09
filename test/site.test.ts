// The static site (decision #77): report text is escaped, every number links to a raw result file
// that exists, and the built pages load nothing from another site.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain .mjs module without types
import { escapeHtml, filterBar, findingHtml, num, pathSteps, rawLink } from '../site/render.mjs';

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

  it('every link on every built page resolves: pages and anchors in site/dist, repository files that exist', () => {
    execFileSync('node', ['site/build.mjs']);
    const pages = ['index.html', ...readdirSync('site/dist/gallery').map((f) => `gallery/${f}`)];
    expect(pages.length).toBe(6);
    const html = new Map(pages.map((p) => [p, readFileSync(`site/dist/${p}`, 'utf8')]));
    for (const [pagePath, text] of html) {
      expect(text, pagePath).not.toMatch(/<script|<iframe|<form|\son[a-z]+=/i);
      expect(text, pagePath).toContain(`content="default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'"`);
      for (const [, href] of text.matchAll(/href="([^"]+)"/g)) {
        const repoFile = /^https:\/\/github\.com\/tusharrr5\/diffwatch\/blob\/main\/([^#]+)/.exec(href!);
        if (repoFile) { expect(existsSync(repoFile[1]!), `${pagePath} -> ${href}`).toBe(true); continue; }
        if (/^https:\/\//.test(href!)) continue; // other sites: the PR and commit URLs, checked when recorded
        const [file, anchor] = href!.split('#');
        const target = file === '' ? pagePath : join(dirname(pagePath), file!);
        expect(html.has(target) || existsSync(join('site/dist', target)), `${pagePath} -> ${href}`).toBe(true);
        if (anchor) expect(html.get(target), `${pagePath} -> ${href}`).toContain(`id="${anchor}"`);
      }
    }
  });

  it('the explorer: every affected file carries its usage group, and the filter counts match', () => {
    const finding = {
      id: 'a.ts#f', severity: 'breaking', visibility: 'public', changes: [], export: { kind: 'function', status: 'removed' }, tests: [],
      consumers: [
        { file: 'b.ts', path: [{ file: 'a.ts', role: 'origin' }, { file: 'b.ts', role: 'importer', specifier: './a' }] },
        { file: 'c.ts', usage: 're-exports', path: [] },
        { file: 'd.ts', usage: 'whole-module', path: [] },
        { file: 'e.ts', usage: 'potential', path: [] },
        { file: 'f.ts', usage: 'unresolved', path: [] },
      ],
    };
    const html = findingHtml(finding);
    expect([...html.matchAll(/data-usage="([a-z]+)"/g)].map((m) => m[1])).toEqual(['confirmed', 'reexport', 'potential', 'potential', 'unknown']);
    const bar = filterBar([finding]);
    for (const label of ['all (5)', 'confirmed use (1)', 're-exports only (1)', 'may use (2)', 'unknown (1)']) expect(bar).toContain(label);
    expect(pathSteps(finding.consumers[0]!.path)).toBe('<ol class="path"><li><code>a.ts</code> defines it</li><li><code>b.ts</code> imports it from <code>./a</code></li></ol>');
  });
});
