// Pipeline stage 3: decides how each touched export's contract changed, and how badly.
// Takes: the TouchedExport[] of ONE file (from stage 2). Returns: ChangedExport + ContractChange[]
// for every export that really changed. Comment-only edits and newly added exports return nothing.
import type { ChangedExport, ContractChange, ContractRule, Severity } from '../types.js';
import type { TouchedExport } from '../symbols/changedExports.js';
import { codeDiffers } from '../symbols/tokens.js';
import { printMember, printSignature, signatureOf, type Signature } from './signature.js';

/** Every rule has one fixed severity, so the classification is easy to read and to test. */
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
};

export type ContractResult = { export: ChangedExport; changes: ContractChange[] };

export function compareContracts(touchedInFile: TouchedExport[]): ContractResult[] {
  const renames = findRename(touchedInFile);
  const results: ContractResult[] = [];
  for (const touched of touchedInFile) {
    if (touched.base === undefined) continue; // new export (or the new half of a rename): nobody depends on it yet
    const baseSignature = signatureOf(touched.base);

    const renamedTo = renames.get(touched.name);
    if (renamedTo !== undefined) {
      const headText = printSignature(signatureOf(renamedTo.head!));
      results.push({
        export: changedExport(touched, 'renamed', baseSignature, headText, renamedTo.name),
        changes: [change('export-renamed', `export \`${touched.name}\` was renamed to \`${renamedTo.name}\``)],
      });
      continue;
    }
    if (touched.head === undefined) {
      results.push({
        export: changedExport(touched, 'removed', baseSignature),
        changes: [change('export-removed', `export \`${touched.name}\` was removed`)],
      });
      continue;
    }

    const headSignature = signatureOf(touched.head);
    const changes = compareSignatures(baseSignature, headSignature);
    if (changes.length === 0) changes.push(...behaviourChanges(touched));
    if (changes.length > 0) {
      results.push({ export: changedExport(touched, 'modified', baseSignature, printSignature(headSignature)), changes });
    }
  }
  return results;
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

function compareSignatures(base: Signature, head: Signature): ContractChange[] {
  if (base.kind === 'function' && head.kind === 'function') return compareFunctions(base, head);
  if (base.kind === 'object' && head.kind === 'object') return compareObjects(base, head);
  const before = printSignature(base);
  const after = printSignature(head);
  return before === after ? [] : [change('type-changed', `type changed from \`${before}\` to \`${after}\``)];
}

function compareFunctions(
  base: Extract<Signature, { kind: 'function' }>,
  head: Extract<Signature, { kind: 'function' }>,
): ContractChange[] {
  const changes: ContractChange[] = [];
  // Parameters are matched by position: callers pass arguments by position, not by name.
  for (let i = 0; i < Math.max(base.params.length, head.params.length); i++) {
    const before = base.params[i];
    const after = head.params[i];
    if (before && !after) {
      changes.push(change('param-removed', `parameter \`${before.name}\` was removed`));
    } else if (!before && after) {
      const optional = after.optional || after.rest;
      changes.push(optional
        ? change('param-added-optional', `optional parameter \`${after.name}: ${after.type}\` was added`)
        : change('param-added-required', `required parameter \`${after.name}: ${after.type}\` was added`));
    } else if (before && after) {
      if (before.type !== after.type) {
        changes.push(change('param-type-changed', `parameter \`${after.name}\` type changed from \`${before.type}\` to \`${after.type}\``));
      }
      if (before.optional && !after.optional) changes.push(change('param-made-required', `parameter \`${after.name}\` is now required`));
      if (!before.optional && after.optional) changes.push(change('param-made-optional', `parameter \`${after.name}\` is now optional`));
    }
  }
  if (base.returnType !== head.returnType) {
    changes.push(change('return-type-changed', `return type changed from \`${base.returnType}\` to \`${head.returnType}\``));
  }
  return changes;
}

function compareObjects(
  base: Extract<Signature, { kind: 'object' }>,
  head: Extract<Signature, { kind: 'object' }>,
): ContractChange[] {
  const changes: ContractChange[] = [];
  const headByName = new Map(head.members.map((m) => [m.name, m]));
  const baseNames = new Set(base.members.map((m) => m.name));
  for (const before of base.members) {
    const after = headByName.get(before.name);
    if (after === undefined) {
      changes.push(change('member-removed', `member \`${before.name}\` was removed`));
    } else if (printMember(before) !== printMember(after)) {
      changes.push(change('member-type-changed', `member \`${before.name}\` changed from \`${printMember(before)}\` to \`${printMember(after)}\``));
    }
  }
  for (const after of head.members) {
    if (baseNames.has(after.name)) continue;
    changes.push(after.optional
      ? change('member-added-optional', `optional member \`${after.name}: ${after.type}\` was added`)
      : change('member-added-required', `required member \`${after.name}: ${after.type}\` was added`));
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
    const list = helpers.map((name) => `\`${name}\``).join(', ');
    const noun = helpers.length === 1 ? 'internal helper' : 'internal helpers';
    changes.push(change('internal-helper-changed', `${noun} ${list} changed; the signature is the same`));
  }
  return changes;
}

function change(rule: ContractRule, detail: string): ContractChange {
  return { rule, severity: RULE_SEVERITY[rule], detail };
}
