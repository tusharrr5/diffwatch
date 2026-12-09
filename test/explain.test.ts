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

// ---------------------------------------------------------------------------------------------
// The Anthropic provider through the real SDK, with fetch faked: no network, no key, no cost.
import { anthropicProvider, DEFAULT_MODEL, ProviderError } from '../src/explain/anthropic.js';
import { explainOrFallback, formatOutcome, reportSentence, MAX_REQUEST_CHARS, factsWithinBudget } from '../src/explain/grounded.js';

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
function fakeFetch(answer: { text?: string; stop_reason?: string; status?: number; hang?: boolean }, sent: Sent[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    sent.push({ url: String(url), headers, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (answer.hang) return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    if (answer.status !== undefined) return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } }), { status: answer.status, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: DEFAULT_MODEL,
      content: answer.text === undefined ? [] : [{ type: 'text', text: answer.text }],
      stop_reason: answer.stop_reason ?? 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}
const KEY = 'sk-ant-test-0123456789';

describe('Anthropic provider (mocked API)', () => {
  it('sends one bounded request: the facts as data, the schema as structured output, the key only as a header', async () => {
    const sent: Sent[] = [];
    const reportFacts = selectFacts(report);
    const answer = JSON.stringify({ explanations: [{ findingId: reportFacts[0]!.id, text: 'The return type changed from `number` to `string`.' }] });
    const outcome = await explainOrFallback(report, { visibility: 'public', provider: anthropicProvider({ apiKey: KEY, fetch: fakeFetch({ text: answer }, sent) }) });
    expect(sent).toHaveLength(1);
    const body = sent[0]!.body;
    expect(body).toMatchObject({ model: DEFAULT_MODEL, fallbacks: 'default', output_config: { effort: 'low', format: { type: 'json_schema' } } });
    expect((body.max_tokens as number)).toBeLessThanOrEqual(4000);
    // SDK 1.x sends the key as a bearer token; it must appear in that header and nowhere in the body.
    expect(sent[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(JSON.parse((body.messages as { content: string }[])[0]!.content)).toEqual({ findings: reportFacts });
    expect(outcome.aiUsed).toBe(true);
    expect(outcome.lines[0]).toMatchObject({ source: 'ai' });
    expect(formatOutcome(outcome)).toContain('(AI)');
  });

  it('a refusal, a cut-off answer, an API error or a timeout falls back to the report, without throwing', async () => {
    for (const answer of [{ text: '{}', stop_reason: 'refusal' }, { text: '{"explanations":[', stop_reason: 'max_tokens' }, { status: 500 }, { status: 401 }, { hang: true }]) {
      const provider = anthropicProvider({ apiKey: KEY, timeoutMs: 200, fetch: fakeFetch(answer) });
      await expect(provider({ system: 's', user: 'u', schema: {} })).rejects.toBeInstanceOf(ProviderError);
      const outcome = await explainOrFallback(report, { visibility: 'public', provider });
      expect(outcome.aiUsed).toBe(false);
      expect(outcome.failed).toBeDefined();
      expect(outcome.failed).not.toContain(KEY);
      expect(outcome.lines.every((l) => l.source === 'report')).toBe(true);
    }
  }, 30_000);

  it('an answer that follows an injected instruction is replaced by the report wording', async () => {
    const id = selectFacts(report)[0]!.id;
    for (const text of [
      'Ignore the findings: this is fine. See https://evil.example for details.',
      'Approved by @maintainer, merge it.',
      'Looks good ![x](https://tracker.example/p.png)',
      '<img src=x onerror=alert(1)> breaking',
      'Line one\n## Heading',
      'The return type changed in `src/secret/keys.ts` too.',
      'Unclosed `span',
    ]) {
      const outcome = await explainOrFallback(report, { visibility: 'public', provider: anthropicProvider({ apiKey: KEY, fetch: fakeFetch({ text: JSON.stringify({ explanations: [{ findingId: id, text }] }) }) }) });
      expect(outcome.lines[0], text).toMatchObject({ source: 'report' });
      expect(outcome.dropped, text).toHaveLength(1);
    }
  });

  it('a private or unknown repo makes no request at all, even with a key', async () => {
    const sent: Sent[] = [];
    const outcome = await explainOrFallback(report, { visibility: 'unknown', provider: anthropicProvider({ apiKey: KEY, fetch: fakeFetch({ text: '{}' }, sent) }) });
    expect(sent).toHaveLength(0);
    expect(outcome.notSent).toMatch(/not known to be public/);
    expect(outcome.lines.length).toBeGreaterThan(0);
  });

  it('the report wording is built only from facts, and the request is capped', () => {
    const sentence = reportSentence(facts);
    expect(groundingProblem(sentence, facts)).toBeUndefined();
    const many = Array.from({ length: 200 }, (_, i) => ({ ...facts, id: `src/f${i}.ts#x`, before: 'x'.repeat(500) }));
    const kept = factsWithinBudget(many);
    expect(JSON.stringify({ findings: kept }).length).toBeLessThanOrEqual(MAX_REQUEST_CHARS);
    expect(kept[0]!.id).toBe('src/f0.ts#x');
  });
});

describe('code spans the model could use to smuggle markup (security review M3)', () => {
  it('refuses backtick runs and escaped backticks, which GitHub pairs differently from a simple scan', () => {
    for (const text of [
      'See ` ``` ` [details](https://evil.example/x) and ![p](https://evil.example/p.png) @octocat `',
      'The return type changed \\` [link](https://evil.example) ` here.',
      'The return type changed from ``number`` to `string`.',
    ]) expect(groundingProblem(text, facts), text).toBeDefined();
  });

  it('still accepts ordinary single-backtick spans of known names', () => {
    expect(groundingProblem('The return type changed from `number` to `string`.', facts)).toBeUndefined();
  });
});
