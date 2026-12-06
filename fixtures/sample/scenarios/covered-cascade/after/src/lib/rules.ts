// Validation rules built on one shared rule, like zod's schemas built on $ZodType.

/** The check every other rule starts with. */
export function baseRule(value: string): boolean {
  return value.trim().length > 0;
}

/** Lowercase letters only. */
export function nameRule(value: string): boolean {
  return baseRule(value) && /^[a-z]+$/.test(value);
}

/** Has an @ sign. */
export function emailRule(value: string): boolean {
  return baseRule(value) && value.includes('@');
}
