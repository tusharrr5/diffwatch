// Decides how bad a type change is from WHICH WAY data flows and HOW the type changed.
// Takes: a position's polarity (polarity.ts) and the old/new types from ONE program.
// Returns: a severity plus a short reason, or undefined to keep the rule's fixed severity.
import type { ts } from 'ts-morph';
import type { ContractRule, Severity } from '../types.js';
import type { Polarity } from './polarity.js';

/**
 * - widened:    every old value still fits the new type (`boolean` -> `boolean | fn`)
 * - narrowed:   every new value fits the old type (`number` -> `200 | 404`)
 * - equivalent: both (e.g. a type renamed, or `any` involved)
 * - unrelated:  neither
 */
export type Relation = 'widened' | 'narrowed' | 'equivalent' | 'unrelated';

export function relate(checker: ts.TypeChecker, before: ts.Type, after: ts.Type): Relation {
  const oldFitsNew = checker.isTypeAssignableTo(before, after);
  const newFitsOld = checker.isTypeAssignableTo(after, before);
  if (oldFitsNew && newFitsOld) return 'equivalent';
  if (oldFitsNew) return 'widened';
  if (newFitsOld) return 'narrowed';
  return 'unrelated';
}

/**
 * How many elements were appended to a tuple: `readonly ['get', 'post']` -> `[..., 'query']` is 1.
 * 0 if either type isn't a tuple, the new one isn't longer, or an old element changed.
 * Needed because a tuple's length is part of its type, so `relate` calls these "unrelated"
 * even though every old element is still there (decision #38).
 */
export function appendedElements(checker: ts.TypeChecker, before: ts.Type, after: ts.Type): number {
  if (!checker.isTupleType(before) || !checker.isTupleType(after)) return 0;
  const oldElements = checker.getTypeArguments(before as ts.TypeReference);
  const newElements = checker.getTypeArguments(after as ts.TypeReference);
  if (newElements.length <= oldElements.length) return 0;
  const samePrefix = oldElements.every((element, i) => relate(checker, element, newElements[i]!) === 'equivalent');
  return samePrefix ? newElements.length - oldElements.length : 0;
}

export type Verdict = { severity: Severity; reason: string };

/**
 * Elements appended to a tuple break both directions: callers that pass it must now pass the
 * new elements, and code that reads it may get a value its old element type doesn't include.
 */
export function appendedVerdict(position: Polarity, added: number): Verdict | undefined {
  if (position === 'unknown') return undefined;
  const what = `${added} element${added === 1 ? ' was' : 's were'} added at the end`;
  const forReaders = 'code that reads it may get a value its old element type does not include';
  const forCallers = `callers that pass it must now pass ${added === 1 ? 'it' : 'them'}`;
  if (position === 'out') return { severity: 'breaking', reason: `${what}, so ${forReaders}` };
  if (position === 'in') return { severity: 'breaking', reason: `${what}, so ${forCallers}` };
  return { severity: 'breaking', reason: `${what}: ${forCallers}, and ${forReaders}` };
}

/** Rules whose severity depends on variance; every other rule keeps its fixed severity. */
const TYPE_RULES: ContractRule[] = ['param-type-changed', 'return-type-changed', 'member-type-changed', 'type-changed'];

/**
 * The variance table (decision #30):
 *
 *   change \ position   in (callers pass it)   out (callers read it)   both
 *   widened             non-breaking           breaking                possibly-breaking
 *   narrowed            breaking               non-breaking            possibly-breaking
 *   equivalent          non-breaking           non-breaking            non-breaking
 *   unrelated           breaking               breaking                breaking
 *   required member +   breaking               non-breaking            (default: possibly-breaking)
 *
 * `both`: a change that is safe in one direction breaks only the code using the type the
 * other way, so it is possibly-breaking and the reason names which code is at risk.
 * Unknown position, or no types to compare: undefined, i.e. keep the rule's default.
 */
export function varianceVerdict(rule: ContractRule, position: Polarity, relation: Relation | undefined): Verdict | undefined {
  if (position === 'unknown') return undefined;
  if (position === 'both') return bothWaysVerdict(rule, relation);
  if (rule === 'member-added-required') {
    const severity: Severity = position === 'out' ? 'non-breaking' : 'breaking';
    return { severity, reason: memberReason(position) };
  }
  if (!TYPE_RULES.includes(rule) || relation === undefined) return undefined;
  if (relation === 'equivalent') {
    return { severity: 'non-breaking', reason: 'the old and new types are assignable to each other, so existing code still compiles' };
  }
  if (relation === 'unrelated') return { severity: 'breaking', reason: 'the old and new types are unrelated' };
  const safe = (relation === 'widened' && position === 'in') || (relation === 'narrowed' && position === 'out');
  const where = position === 'in' ? 'where callers pass it in' : 'where callers read it';
  return safe
    ? { severity: 'non-breaking', reason: `${relation} ${where}, so existing code still compiles` }
    : { severity: 'breaking', reason: `${relation} ${where}, so existing code may stop compiling` };
}

/** A type that callers both pass in and read: one-way-safe changes become possibly-breaking. */
function bothWaysVerdict(rule: ContractRule, relation: Relation | undefined): Verdict | undefined {
  if (!TYPE_RULES.includes(rule) || relation === undefined) return undefined; // e.g. a new required member: keep the default
  if (relation === 'equivalent') {
    return { severity: 'non-breaking', reason: 'the old and new types are assignable to each other, so existing code still compiles' };
  }
  if (relation === 'unrelated') return { severity: 'breaking', reason: 'the old and new types are unrelated' };
  const [safeFor, atRisk] = relation === 'widened' ? ['passes it in', 'reads it'] : ['reads it', 'passes it in'];
  return {
    severity: 'possibly-breaking',
    reason: `${relation}, and callers both pass it in and read it: safe for code that ${safeFor}, but code that ${atRisk} may stop compiling`,
  };
}

function memberReason(position: 'in' | 'out'): string {
  return position === 'out'
    ? 'callers only read this type, so existing code still compiles'
    : 'callers build this type, so they must now provide it';
}
