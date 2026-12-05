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

export type Verdict = { severity: Severity; reason: string };

/** Rules whose severity depends on variance; every other rule keeps its fixed severity. */
const TYPE_RULES: ContractRule[] = ['param-type-changed', 'return-type-changed', 'member-type-changed', 'type-changed'];

/**
 * The variance table (decision #30):
 *
 *   change \ position   in (callers pass it)   out (callers read it)   both
 *   widened             non-breaking           breaking                breaking
 *   narrowed            breaking               non-breaking            breaking
 *   equivalent          non-breaking           non-breaking            non-breaking
 *   unrelated           breaking               breaking                breaking
 *   required member +   breaking               non-breaking            breaking
 *
 * Unknown position, or no types to compare: undefined (keep the fixed severity).
 */
export function varianceVerdict(rule: ContractRule, position: Polarity, relation: Relation | undefined): Verdict | undefined {
  if (position === 'unknown') return undefined;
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
  const where = position === 'in' ? 'where callers pass it in' : position === 'out' ? 'where callers read it' : 'where callers both pass it in and read it';
  return safe
    ? { severity: 'non-breaking', reason: `${relation} ${where}, so existing code still compiles` }
    : { severity: 'breaking', reason: `${relation} ${where}, so existing code may stop compiling` };
}

function memberReason(position: Polarity): string {
  if (position === 'out') return 'callers only read this type, so existing code still compiles';
  if (position === 'in') return 'callers build this type, so they must now provide it';
  return 'callers both build and read this type, so builders must now provide it';
}
