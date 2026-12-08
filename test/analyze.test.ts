// End-to-end tests: for every fixture change, DiffWatch must produce exactly the expected
// report in fixtures/expected/<tag>.json (the spec), and produce it identically every time.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { analyze } from '../src/analyze.js';
import { formatJson } from '../src/report/json.js';
import { formatText } from '../src/report/text.js';

const repo = inject('fixtureRepo');
const EXPECTED_DIR = resolve(import.meta.dirname, '../fixtures/expected');
const tags = readdirSync(EXPECTED_DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();

describe('analyze matches the expected report', () => {
  it.each(tags)('%s', (tag) => {
    const expected = JSON.parse(readFileSync(resolve(EXPECTED_DIR, `${tag}.json`), 'utf8')) as { base: { ref: string } };
    // Most specs compare against `base`; scenarios compare against their own `<tag>-before`.
    const base = expected.base.ref;
    // Round-trip through JSON so the comparison is about the printed report, not JS objects.
    const actual: unknown = JSON.parse(formatJson(analyze({ repo, base, head: tag })));
    expect(actual).toStrictEqual(expected);
  });
});

describe('determinism', () => {
  it('gives byte-identical JSON on repeated runs', () => {
    const run = () => formatJson(analyze({ repo, base: 'base', head: 'callers-updated' }));
    expect(run()).toBe(run());
  });
});

describe('text report', () => {
  it('shows what changed, who is affected, the path and the tests', () => {
    const text = formatText(analyze({ repo, base: 'base', head: 'return-type' }));
    expect(text).toContain('## BREAKING: `src/lib/math.ts#add` (function, modified)');
    expect(text).toContain('- breaking: return type changed from `number` to `string`');
    expect(text).toContain("- `src/services/cart.ts` (needs review)\n  - via: `src/lib/math.ts#add` → `src/services/cart.ts` (`@lib/math`)");
    expect(text).toContain('- `test/cart.test.ts` (needs review, distance 2)');
  });

  it('an internal break with every caller updated: own heading, left out of the breaking total but still named (decision #52)', () => {
    const text = formatText(analyze({ repo, base: 'base', head: 'callers-updated' }));
    expect(text).toContain('\n0 breaking · 0 possibly breaking · 1 non-breaking · 2 file(s) changed · 1 breaking (internal) with all callers updated\n');
    expect(text).toContain('## BREAKING (internal) · all callers updated in this PR: `src/lib/format.ts#formatPrice` (function, renamed)');
  });

  it('marks indirect findings and names what they go through', () => {
    const text = formatText(analyze({ repo, base: 'same-file-dependent-before', head: 'same-file-dependent' }));
    expect(text).toContain('## NON-BREAKING: `src/lib/pricing.ts#finalPrice` (function, modified, indirect via `roundPrice`)');
    expect(text).toContain('## BREAKING: `src/lib/pricing.ts#DisplayOptions` (interface, modified, indirect via `PriceOptions`)');
  });

  it('shows the 5 best-ranked tests, the one that imports the changed name first, then "+N more"', () => {
    const text = formatText(analyze({ repo, base: 'test-ranking-before', head: 'test-ranking' }));
    const tests = text.slice(text.indexOf('### Tests to run (7)'));
    const listed = [...tests.matchAll(/^- `(test\/[^`]+)`/gm)].map((match) => match[1]);
    expect(listed).toEqual(['test/z-clamp.test.ts', 'test/api-1.test.ts', 'test/api-2.test.ts', 'test/api-3.test.ts', 'test/api-4.test.ts']);
    expect(tests).toContain('- `test/z-clamp.test.ts` (needs review, imports it, name matches `clamp`, distance 2)');
    expect(tests).toContain('- +2 more (all are listed in --json)');
  });

  it('lists hidden mention-only findings, and --show-mentions reports them in full', () => {
    const range = { repo, base: 'module-augmentation-before', head: 'module-augmentation' };
    const text = formatText(analyze(range));
    expect(text).toContain('## Hidden (1): only name a changed type, same signature');
    expect(text).toContain('- `src/lib/registry.ts#lookup`');

    const shown = analyze({ ...range, showMentions: true });
    expect(shown.hiddenMentionOnly).toBeUndefined();
    const lookup = shown.findings.find((finding) => finding.id === 'src/lib/registry.ts#lookup');
    expect(lookup?.changes.map((change) => change.rule)).toEqual(['uses-changed-export']);
    expect(shown.summary.nonBreaking).toBe(1);
  });

  it('names the public export a type is reached through', () => {
    const text = formatText(analyze({ repo, base: 'public-type-chain-before', head: 'public-type-chain' }));
    expect(text).toContain(
      "- API: public, through the types of `FetchOptions` → `HttpMethod`, exported via `src/lib/fetch-options.ts#FetchOptions` → [barrel] `src/lib/index.ts` (`./fetch-options`)",
    );
  });

  it('lists covered cascades as hidden, and showCovered reports them in full', () => {
    const range = { repo, base: 'covered-cascade-before', head: 'covered-cascade' };
    const text = formatText(analyze(range));
    expect(text).toContain('## Hidden (1): same signature, add no affected file or test');
    expect(text).toContain('- `src/lib/rules.ts#nameRule`');

    const shown = analyze({ ...range, showCovered: true });
    expect(shown.hiddenCovered).toBeUndefined();
    expect(shown.findings.map((finding) => finding.id)).toContain('src/lib/rules.ts#nameRule');
  });

  it('lists new exports by name, without a finding', () => {
    const text = formatText(analyze({ repo, base: 'base', head: 'added-exports' }));
    expect(text).toContain('## Added exports (3): new, so nothing depends on them yet');
    expect(text).toContain('- `src/lib/stats.ts#median`');
  });

  it('says so when nothing changed', () => {
    expect(formatText(analyze({ repo, base: 'base', head: 'comment-only' }))).toContain('No exported contract changed.');
  });
});
