// Uses baseRule AND nameRule: everything nameRule reaches, baseRule reaches too.
import { baseRule, nameRule } from '../lib/rules';

export function validName(value: string): boolean {
  return baseRule(value) && nameRule(value);
}
