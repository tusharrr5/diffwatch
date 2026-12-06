// Uses only emailRule: a file that baseRule's finding alone would not list.
import { emailRule } from '../lib/rules';

export function validEmail(value: string): boolean {
  return emailRule(value);
}
