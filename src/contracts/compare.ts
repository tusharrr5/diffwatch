// Pipeline stage 3: decides how each touched export's contract changed, and how badly.
// Takes: the TouchedExport[] of ONE file (from stage 2). Returns: ChangedExport + ContractChange[]
// for every export that really changed. Comment-only edits and newly added exports return nothing.
// A second pass adds INDIRECT findings: same-file exports that use one that changed.
// Given a VarianceContext, type changes are judged by which way data flows (decision #30).
import type { ts } from 'ts-morph';
import { code } from '../report/markdown.js';
import type { Declaration } from '../symbols/declarations.js';
import type { ChangedExport, ContractChange, ContractRule, Severity } from '../types.js';
import type { TouchedExport } from '../symbols/changedExports.js';
import { codeDiffers } from '../symbols/tokens.js';
import { flip, type Polarity } from './polarity.js';
import { printMember, printSignature, signatureOf, type Signature } from './signature.js';
import { appendedElements, appendedVerdict, relate, varianceVerdict, type Verdict } from './variance.js';

/**
 * Every rule has one DEFAULT severity. With variance, the type rules and `member-added-required`
 * can move away from it when the direction of data flow is known (see variance.ts).
 */
export const RULE_SEVERITY: Record<ContractRule, Severity> = {
  'export-removed': 'breaking',
  'export-renamed': 'breaking',
  'param-removed': 'breaking',
  'param-added-required': 'breaking',
  'param-made-required': 'breaking',
  'param-added-optional': 'non-breaking',
  'param-made-optional': 'non-breaking',
  'param-type-changed': 'breaking',
  'return-type-changed': 'breaking',
  'member-removed': 'breaking',
  // Breaks code that builds the object, not code that only reads it.
  'member-added-required': 'possibly-breaking',
  'member-added-optional': 'non-breaking',
  'member-type-changed': 'breaking',
  'type-changed': 'possibly-breaking',
  'body-only': 'non-breaking',
  'internal-helper-changed': 'non-breaking',
  'uses-changed-export': 'non-breaking',
};

export type ContractResult = {
  export: ChangedExport;
  changes: ContractChange[];
  /** Its only change is `uses-changed-export`, and it names the changed exports only in types (decision #35). */
  mentionOnly?: boolean;
  /** The `indirectVia` names it uses only in its types, not in code it runs (decision #37). */
  typeVia?: string[];
};

/** What stage 3 needs to judge type changes by variance. Without it, every rule keeps its default. */
export type VarianceContext = {
  /** Which way data flows through this export (from its BASE declaration). */
  polarityOf(declaration: Declaration): Polarity;
  /** The same export parsed from the base text but inside the HEAD program, so types are comparable. */
  baseCopy(name: string): Declaration | undefined;
};

/** Per export: its position, the base types (from the base copy) and the checker that owns them. */
type Judge = { position: Polarity; baseTypes: Signature | undefined; checker: ts.TypeChecker };

export function compareContracts(touchedInFile: TouchedExport[], variance?: VarianceContext): ContractResult[] {
  const renames = findRename(touchedInFile);
  const results: ContractResult[] = [];
  for (const touched of touchedInFile) {
    if (touched.indirectCandidate) continue; // handled by indirectResults, once we know what changed
    if (touched.base === undefined) continue; // new export (or the new half of a rename): nobody depends on it yet
    const baseSignature = signatureOf(touched.base);

    const renamedTo = renames.get(touched.name);
    if (renamedTo !== undefined) {
      const headText = printSignature(signatureOf(renamedTo.head!));
      results.push({
        export: changedExport(touched, 'renamed', baseSignature, headText, renamedTo.name),
        changes: [change('export-renamed', `export ${code(touched.name)} was renamed to ${code(renamedTo.name)}`)],
      });
      continue;
    }
    if (touched.head === undefined) {
      results.push({
        export: changedExport(touched, 'removed', baseSignature),
        changes: [change('export-removed', `export ${code(touched.name)} was removed`)],
      });
      continue;
    }

    const headSignature = signatureOf(touched.head);
    const changes = compareSignatures(baseSignature, headSignature, judgeFor(touched, variance));
    if (changes.length === 0) changes.push(...behaviourChanges(touched));
    if (changes.length > 0) {
      results.push({ export: changedExport(touched, 'modified', baseSignature, printSignature(headSignature)), changes });
    }
  }
  return [...results, ...indirectResults(touchedInFile, results, variance)];
}

function judgeFor(touched: TouchedExport, variance: VarianceContext | undefined): Judge | undefined {
  if (variance === undefined || touched.base === undefined || touched.head === undefined) return undefined;
  const copy = variance.baseCopy(touched.name);
  return {
    position: variance.polarityOf(touched.base),
    baseTypes: copy === undefined ? undefined : signatureOf(copy),
    checker: touched.head.nodes[0]!.getProject().getTypeChecker().compilerObject,
  };
}

/**
 * Exports with no finding of their own that use (through helpers or other exports) one that
 * has a finding. Their real signature is still compared: `interface Options extends KyOptions`
 * loses a member when KyOptions does. If it didn't change, they get `uses-changed-export`.
 * Decision #28.
 */
function indirectResults(touchedInFile: TouchedExport[], direct: ContractResult[], variance?: VarianceContext): ContractResult[] {
  const reported = new Set(direct.map((result) => result.export.name));
  // A renamed export is used under its NEW name at head.
  const changed = new Set(direct.flatMap((result) => [result.export.name, ...(result.export.newName ? [result.export.newName] : [])]));
  const pending = touchedInFile.filter((t) => !reported.has(t.name) && t.base !== undefined && t.head !== undefined);

  // Names only, no type checker: grow `changed` until no pending export uses anything new.
  let grew = true;
  while (grew) {
    grew = false;
    for (const touched of pending) {
      if (!changed.has(touched.name) && touched.usesExports.some((name) => changed.has(name))) {
        changed.add(touched.name);
        grew = true;
      }
    }
  }

  const results: ContractResult[] = [];
  for (const touched of pending) {
    const via = touched.usesExports.filter((name) => changed.has(name));
    if (via.length === 0) continue;
    const baseSignature = signatureOf(touched.base!);
    const headSignature = signatureOf(touched.head!);
    const changes = compareSignatures(baseSignature, headSignature, judgeFor(touched, variance));
    let mentionOnly = false;
    if (changes.length === 0) {
      const list = via.map((name) => code(name)).join(', ');
      changes.push(change('uses-changed-export', `uses ${list}, which changed in this PR; the signature is the same`));
      // Same signature, and nothing it runs touches the changed exports: only its types name them.
      mentionOnly = via.every((name) => !touched.valueUses.includes(name));
    }
    const exported = changedExport(touched, 'modified', baseSignature, printSignature(headSignature));
    const typeVia = via.filter((name) => !touched.valueUses.includes(name));
    results.push({
      export: { ...withIndirect(exported, via) },
      changes,
      ...(mentionOnly ? { mentionOnly } : {}),
      ...(typeVia.length > 0 ? { typeVia } : {}),
    });
  }
  return results;
}

/** Inserts `indirectVia` right after `status`, so the JSON reads in a natural order. */
function withIndirect(exported: ChangedExport, via: string[]): ChangedExport {
  const { baseSignature, headSignature, ...head } = exported;
  return {
    ...head,
    indirectVia: via,
    ...(baseSignature !== undefined && { baseSignature }),
    ...(headSignature !== undefined && { headSignature }),
  };
}

/** Builds the object with its keys in the same order as the report JSON, so output reads consistently. */
function changedExport(
  touched: TouchedExport,
  status: ChangedExport['status'],
  baseSignature: Signature,
  headText?: string,
  newName?: string,
): ChangedExport {
  return {
    file: touched.file,
    name: touched.name,
    kind: (touched.head ?? touched.base)!.kind,
    status,
    ...(newName !== undefined && { newName }),
    baseSignature: printSignature(baseSignature),
    ...(headText !== undefined && { headSignature: headText }),
  };
}

/**
 * A rename is reported only when it is unambiguous: exactly one export disappeared and
 * exactly one appeared in this file, with the same kind and the same signature.
 * Returns: old name -> the new export.
 */
/**
 * Exports that exist only at head and aren't the new half of a rename. They get no finding
 * (decision #16); the report lists their names so the new API surface is visible (decision #42).
 */
export function addedExports(touchedInFile: TouchedExport[]): string[] {
  const renamedTo = new Set([...findRename(touchedInFile).values()].map((touched) => touched.name));
  return touchedInFile
    .filter((touched) => touched.base === undefined && touched.head !== undefined && !renamedTo.has(touched.name))
    .map((touched) => touched.name);
}

function findRename(touched: TouchedExport[]): Map<string, TouchedExport> {
  const removed = touched.filter((t) => t.base && !t.head);
  const added = touched.filter((t) => t.head && !t.base);
  const [oldOne] = removed;
  const [newOne] = added;
  if (removed.length !== 1 || added.length !== 1 || !oldOne || !newOne) return new Map();
  const sameKind = oldOne.base!.kind === newOne.head!.kind;
  const sameShape = printSignature(signatureOf(oldOne.base!)) === printSignature(signatureOf(newOne.head!));
  return sameKind && sameShape ? new Map([[oldOne.name, newOne]]) : new Map();
}

/** Text decides WHETHER something changed; `judge` (if any) decides how bad it is. */
function compareSignatures(base: Signature, head: Signature, judge?: Judge): ContractChange[] {
  if (base.kind === 'function' && head.kind === 'function') return compareFunctions(base, head, judge);
  if (base.kind === 'object' && head.kind === 'object') return compareObjects(base, head, judge);
  const before = printSignature(base);
  const after = printSignature(head);
  if (before === after) return [];
  const baseType = judge?.baseTypes?.kind === 'value' ? judge.baseTypes.typeRef : undefined;
  const headType = head.kind === 'value' ? head.typeRef : undefined;
  return [judged('type-changed', `type changed from ${code(before)} to ${code(after)}`, judge, judge?.position, baseType, headType)];
}

function compareFunctions(
  base: Extract<Signature, { kind: 'function' }>,
  head: Extract<Signature, { kind: 'function' }>,
  judge?: Judge,
): ContractChange[] {
  const baseTypes = judge?.baseTypes?.kind === 'function' ? judge.baseTypes : undefined;
  const changes: ContractChange[] = [];
  // Parameters are matched by position: callers pass arguments by position, not by name.
  for (let i = 0; i < Math.max(base.params.length, head.params.length); i++) {
    const before = base.params[i];
    const after = head.params[i];
    if (before && !after) {
      changes.push(change('param-removed', `parameter ${code(before.name)} was removed`));
    } else if (!before && after) {
      const optional = after.optional || after.rest;
      changes.push(optional
        ? change('param-added-optional', `optional parameter ${code(`${after.name}: ${after.type}`)} was added`)
        : change('param-added-required', `required parameter ${code(`${after.name}: ${after.type}`)} was added`));
    } else if (before && after) {
      if (before.type !== after.type) {
        // Callers SUPPLY arguments, so a parameter flows the opposite way to the function itself.
        const detail = `parameter ${code(after.name)} type changed from ${code(before.type)} to ${code(after.type)}`;
        changes.push(judged('param-type-changed', detail, judge, flip(judge?.position ?? 'unknown'), baseTypes?.params[i]?.typeRef, after.typeRef));
      }
      if (before.optional && !after.optional) changes.push(change('param-made-required', `parameter ${code(after.name)} is now required`));
      if (!before.optional && after.optional) changes.push(change('param-made-optional', `parameter ${code(after.name)} is now optional`));
    }
  }
  if (base.returnType !== head.returnType) {
    const detail = `return type changed from ${code(base.returnType)} to ${code(head.returnType)}`;
    changes.push(judged('return-type-changed', detail, judge, judge?.position, baseTypes?.returnTypeRef, head.returnTypeRef));
  }
  return changes;
}

function compareObjects(
  base: Extract<Signature, { kind: 'object' }>,
  head: Extract<Signature, { kind: 'object' }>,
  judge?: Judge,
): ContractChange[] {
  const baseTypes = judge?.baseTypes?.kind === 'object' ? new Map(judge.baseTypes.members.map((m) => [m.name, m])) : undefined;
  const changes: ContractChange[] = [];
  const headByName = new Map(head.members.map((m) => [m.name, m]));
  const baseNames = new Set(base.members.map((m) => m.name));
  for (const before of base.members) {
    const after = headByName.get(before.name);
    if (after === undefined) {
      changes.push(change('member-removed', `member ${code(before.name)} was removed`));
    } else if (printMember(before) !== printMember(after)) {
      const detail = `member ${code(before.name)} changed from ${code(printMember(before))} to ${code(printMember(after))}`;
      // typeRef leaves out the `undefined` of `x?:`, so if only `?` changed the types look equal:
      // then don't judge by variance and keep the default severity.
      const sameOptional = before.optional === after.optional;
      const baseType = sameOptional ? baseTypes?.get(before.name)?.typeRef : undefined;
      changes.push(judged('member-type-changed', detail, judge, judge?.position, baseType, after.typeRef));
    }
  }
  for (const after of head.members) {
    if (baseNames.has(after.name)) continue;
    changes.push(after.optional
      ? change('member-added-optional', `optional member ${code(`${after.name}: ${after.type}`)} was added`)
      : judged('member-added-required', `required member ${code(`${after.name}: ${after.type}`)} was added`, judge, judge?.position));
  }
  return changes;
}

/** Same signature: did the code itself (or a private helper it uses) really change? */
function behaviourChanges(touched: TouchedExport): ContractChange[] {
  const changes: ContractChange[] = [];
  if (touched.directlyChanged && codeDiffers(touched.base!.nodes, touched.head!.nodes)) {
    changes.push(change('body-only', 'only the body changed; the signature is the same'));
  }
  const helpers = touched.changedHelpers.filter((name) => {
    const before = touched.baseHelpers.get(name);
    const after = touched.headHelpers.get(name);
    return !before || !after || codeDiffers(before.nodes, after.nodes);
  });
  if (helpers.length > 0) {
    const list = helpers.map((name) => code(name)).join(', ');
    const noun = helpers.length === 1 ? 'internal helper' : 'internal helpers';
    changes.push(change('internal-helper-changed', `${noun} ${list} changed; the signature is the same`));
  }
  return changes;
}

function change(rule: ContractRule, detail: string): ContractChange {
  return { rule, severity: RULE_SEVERITY[rule], detail };
}

/**
 * A change whose severity may depend on variance. The reason is added to the detail only when
 * variance moved the severity away from the rule's default, so a reader sees why.
 */
function judged(
  rule: ContractRule,
  detail: string,
  judge: Judge | undefined,
  position: Polarity | undefined,
  before?: ts.Type,
  after?: ts.Type,
): ContractChange {
  if (judge === undefined || position === undefined) return change(rule, detail);
  const added = before !== undefined && after !== undefined ? appendedElements(judge.checker, before, after) : 0;
  const verdict = added > 0 ? appendedVerdict(position, added) : varianceFor(rule, position, judge, before, after);
  if (verdict === undefined || verdict.severity === RULE_SEVERITY[rule]) return change(rule, detail);
  return { rule, severity: verdict.severity, detail: `${detail}; ${verdict.reason}` };
}

function varianceFor(rule: ContractRule, position: Polarity, judge: Judge, before?: ts.Type, after?: ts.Type): Verdict | undefined {
  const relation = before !== undefined && after !== undefined ? relate(judge.checker, before, after) : undefined;
  return varianceVerdict(rule, position, relation);
}
