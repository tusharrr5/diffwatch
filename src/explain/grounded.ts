// Phase 6: an opt-in layer that lets a language model reword findings, and nothing else (decision #78).
// Takes: a finished Report, the repo's visibility, and a provider (a function that answers a prompt).
// Returns: explanations that passed a grounding check, plus every dropped item with its reason.
// The analysis never depends on this: with no provider, or on any failure, the report is unchanged.
import type { Finding, Report } from '../types.js';

/** What the model is given about one finding: facts the deterministic engine already produced. */
export type FindingFacts = {
  id: string;
  kind: string;
  status: string;
  severity: string;
  changes: string[];
  before?: string;
  after?: string;
  affectedFiles: number;
  confirmedFiles: number;
  exampleFiles: string[];
  tests: number;
  exampleTests: string[];
  visibility: string;
};

export type Explanation = { findingId: string; text: string };
export type Dropped = { findingId: string; reason: string };
export type ExplainResult = { explanations: Explanation[]; dropped: Dropped[] };

/** Answers one prompt with JSON text matching OUTPUT_SCHEMA. The real provider is added in a later step. */
export type Provider = (request: { system: string; user: string; schema: object }) => Promise<string>;

export const MAX_FINDINGS = 20;
export const MAX_TEXT = 600;

export const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['explanations'],
  properties: {
    explanations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['findingId', 'text'],
        properties: { findingId: { type: 'string' }, text: { type: 'string' } },
      },
    },
  },
} as const;

export const SYSTEM_PROMPT = `You explain findings from DiffWatch, a tool that reports which exported TypeScript contracts a pull request changed and which files use them.
You receive the findings as JSON facts. For each finding, write one or two plain sentences for a reviewer: what changed and what they should check.
Use only the facts given. Do not add file names, symbol names, numbers or causes that are not in that finding's facts. Put code names and paths in backticks, exactly as written in the facts.
Never call a change safe or risk-free, and never guess at runtime behaviour. If the facts are not enough to say more, restate them plainly.
Answer with JSON only: {"explanations":[{"findingId":"<id from the facts>","text":"..."}]}.`;

export function factsOf(finding: Finding): FindingFacts {
  const confirmed = finding.consumers.filter((c) => c.usage === undefined);
  return {
    id: finding.id,
    kind: finding.export.kind,
    status: finding.export.status,
    severity: finding.severity,
    changes: finding.changes.map((c) => `${c.severity}: ${c.detail}`),
    ...(finding.export.baseSignature === undefined ? {} : { before: finding.export.baseSignature }),
    ...(finding.export.headSignature === undefined ? {} : { after: finding.export.headSignature }),
    affectedFiles: finding.consumers.length,
    confirmedFiles: confirmed.length,
    exampleFiles: confirmed.slice(0, 3).map((c) => c.file),
    tests: finding.tests.length,
    exampleTests: finding.tests.slice(0, 3).map((t) => t.file),
    visibility: finding.visibility,
  };
}

/** Breaking first, then possibly-breaking; non-breaking findings are not sent. At most MAX_FINDINGS. */
export function selectFacts(report: Report): FindingFacts[] {
  const rank = { breaking: 0, 'possibly-breaking': 1, 'non-breaking': 2 } as const;
  return report.findings
    .filter((f) => f.severity !== 'non-breaking')
    .sort((a, b) => rank[a.severity] - rank[b.severity] || a.id.localeCompare(b.id))
    .slice(0, MAX_FINDINGS)
    .map(factsOf);
}

const FORBIDDEN = /\b(safe|risk-free|no risk|guarantee[sd]?|harmless)\b/i;
const PATH_LIKE = /(?:[\w@.-]+\/)+[\w.-]+|\b[\w-]+\.(?:[cm]?[tj]sx?|json)\b/g;

/** Checks one explanation against its finding's facts. Returns the reason to drop it, or undefined. */
export function groundingProblem(text: string, facts: FindingFacts): string | undefined {
  if (text.trim().length === 0) return 'empty';
  if (text.length > MAX_TEXT) return `longer than ${MAX_TEXT} characters`;
  if (FORBIDDEN.test(text)) return 'calls the change safe or guaranteed';
  const known = JSON.stringify(facts);
  for (const [, span] of text.matchAll(/`([^`]+)`/g)) {
    if (!known.includes(span!)) return `names \`${span}\`, which is not in the finding`;
  }
  // Paths and numbers outside backticks are checked too: a model may forget the backticks.
  const bare = text.replace(/`[^`]*`/g, ' ');
  for (const [path] of bare.matchAll(PATH_LIKE)) {
    if (!known.includes(path)) return `names ${path}, which is not in the finding`;
  }
  const numbers = new Set(known.match(/\d+/g) ?? []);
  for (const [n] of bare.matchAll(/\b\d+\b/g)) {
    if (!numbers.has(n)) return `states the number ${n}, which is not in the finding`;
  }
  return undefined;
}

/** Parses the provider's answer and keeps only explanations that trace back to a finding. */
export function validateAnswer(answer: string, facts: FindingFacts[]): ExplainResult {
  const byId = new Map(facts.map((f) => [f.id, f]));
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return { explanations: [], dropped: [{ findingId: '*', reason: 'the answer is not JSON' }] };
  }
  const items = (parsed as { explanations?: unknown }).explanations;
  if (!Array.isArray(items)) return { explanations: [], dropped: [{ findingId: '*', reason: 'the answer has no explanations list' }] };
  const explanations: Explanation[] = [];
  const dropped: Dropped[] = [];
  const seen = new Set<string>();
  for (const item of items as unknown[]) {
    const { findingId, text } = (item ?? {}) as { findingId?: unknown; text?: unknown };
    if (typeof findingId !== 'string' || typeof text !== 'string') {
      dropped.push({ findingId: String(findingId ?? '?'), reason: 'not a {findingId, text} pair' });
      continue;
    }
    const finding = byId.get(findingId);
    if (finding === undefined) {
      dropped.push({ findingId, reason: 'no such finding' });
      continue;
    }
    if (seen.has(findingId)) {
      dropped.push({ findingId, reason: 'second explanation for the same finding' });
      continue;
    }
    const problem = groundingProblem(text, finding);
    if (problem !== undefined) {
      dropped.push({ findingId, reason: problem });
      continue;
    }
    seen.add(findingId);
    explanations.push({ findingId, text: text.trim() });
  }
  return { explanations, dropped };
}

export type ExplainOptions = {
  /** Only 'public' is ever sent. The caller must know it (the Action and App read it from GitHub). */
  visibility: 'public' | 'private' | 'unknown';
  provider: Provider | undefined;
};

export class NotSent extends Error {}

/**
 * Runs the opt-in layer. Throws NotSent, before anything leaves the machine, when there is no provider,
 * the repository is not known to be public, or there is nothing to explain.
 */
export async function explain(report: Report, options: ExplainOptions): Promise<ExplainResult> {
  if (options.provider === undefined) throw new NotSent('no AI provider configured');
  if (options.visibility !== 'public') throw new NotSent(`the repository is ${options.visibility === 'private' ? 'private' : 'not known to be public'}; nothing from it is sent to an AI provider`);
  const facts = selectFacts(report);
  if (facts.length === 0) throw new NotSent('no breaking or possibly-breaking finding to explain');
  const answer = await options.provider({ system: SYSTEM_PROMPT, user: JSON.stringify({ findings: facts }), schema: OUTPUT_SCHEMA });
  return validateAnswer(answer, facts);
}

/** The text section. It names itself as AI wording and points back to the findings it rewords. */
export function formatExplanations(result: ExplainResult): string {
  if (result.explanations.length === 0) return '';
  const lines = ['## In plain words (AI-written, opt-in)', '', 'Rewording of the findings above by a language model, checked against them: anything it could not trace to a finding was dropped. The findings are the source of truth.', ''];
  for (const e of result.explanations) lines.push(`- \`${e.findingId}\`: ${e.text}`);
  if (result.dropped.length > 0) lines.push('', `${result.dropped.length} AI sentence(s) dropped because they did not match the findings.`);
  return lines.join('\n');
}
