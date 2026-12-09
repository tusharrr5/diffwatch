// The opt-in AI layer (decision #78), tested with fake providers only: no network, no model.
// Checks that nothing is sent for private or unknown repos, that only findings' facts are sent,
// and that anything an answer says beyond those facts is dropped with a reason.
import { describe, expect, inject, it } from 'vitest';
import { analyze } from '../src/analyze.js';
import { explain, formatExplanations, groundingProblem, NotSent, selectFacts, validateAnswer, type FindingFacts, type Provider } from '../src/explain/grounded.js';

const repo = inject('fixtureRepo');
const report = analyze({ repo, base: 'base', head: 'return-type' });

const facts: FindingFacts = {
  id: 'src/lib/math.ts#add', kind: 'function', status: 'modified', severity: 'breaking',
  changes: ['breaking: return type changed from `number` to `string`'], before: '(a: number, b: number) => number', after: '(a: number, b: number) => string',
  affectedFiles: 3, confirmedFiles: 2, exampleFiles: ['src/app.ts', 'src/report.ts'], tests: 1, exampleTests: ['test/math.test.ts'], visibility: 'internal',
};

describe('what is sent', () => {
  it('nothing for a private or unknown repository, or without a provider; the provider is never called', async () => {
    let called = 0;
    const provider: Provider = async () => { called++; return '{"explanations":[]}'; };
    await expect(explain(report, { visibility: 'private', provider })).rejects.toBeInstanceOf(NotSent);
    await expect(explain(report, { visibility: 'unknown', provider })).rejects.toThrow(/not known to be public/);
    await expect(explain(report, { visibility: 'public', provider: undefined })).rejects.toThrow(/no AI provider/);
    expect(called).toBe(0);
  });

  it('only facts the engine produced, breaking first, no source file contents', async () => {
    let sent = '';
    const provider: Provider = async ({ user }) => { sent = user; return '{"explanations":[]}'; };
    await explain(report, { visibility: 'public', provider });
    const body = JSON.parse(sent) as { findings: FindingFacts[] };
    expect(body.findings).toEqual(selectFacts(report));
    expect(body.findings.every((f) => f.severity !== 'non-breaking')).toBe(true);
    expect(sent).not.toContain('export function'); // file contents are never part of the facts
  });
});

describe('grounding check', () => {
  it('keeps a restatement of the facts', () => {
    expect(groundingProblem('`add` now returns `string` instead of `number`; 2 files use it, e.g. `src/app.ts`. Run `test/math.test.ts`.', facts)).toBeUndefined();
  });

  it('drops invented names, paths, numbers and reassurance', () => {
    expect(groundingProblem('Callers of `subtract` break.', facts)).toMatch(/subtract/);
    expect(groundingProblem('Check src/billing/invoice.ts too.', facts)).toMatch(/invoice/);
    expect(groundingProblem('About 40 files use it.', facts)).toMatch(/number 40/);
    expect(groundingProblem('This change is safe to merge.', facts)).toMatch(/safe/);
    expect(groundingProblem('x'.repeat(601), facts)).toMatch(/longer/);
  });

  it('an answer about an unknown finding, a duplicate, or malformed JSON is dropped, never shown', () => {
    const result = validateAnswer(JSON.stringify({ explanations: [
      { findingId: facts.id, text: 'The return type of `add` changed.' },
      { findingId: facts.id, text: 'Again.' },
      { findingId: 'src/x.ts#ghost', text: 'Ghost.' },
      { findingId: 7, text: 'bad' },
    ] }), [facts]);
    expect(result.explanations).toEqual([{ findingId: facts.id, text: 'The return type of `add` changed.' }]);
    expect(result.dropped.map((d) => d.reason)).toEqual(['second explanation for the same finding', 'no such finding', 'not a {findingId, text} pair']);
    expect(validateAnswer('Sure! Here you go', [facts]).dropped[0]!.reason).toMatch(/not JSON/);
  });

  it('the section says it is AI wording and that the findings are the source of truth', () => {
    const text = formatExplanations({ explanations: [{ findingId: facts.id, text: 'The return type of `add` changed.' }], dropped: [{ findingId: 'x', reason: 'r' }] });
    expect(text).toContain('AI-written, opt-in');
    expect(text).toContain('source of truth');
    expect(text).toContain('1 AI sentence(s) dropped');
    expect(formatExplanations({ explanations: [], dropped: [] })).toBe('');
  });
});
