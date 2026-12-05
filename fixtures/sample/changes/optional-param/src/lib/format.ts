export interface User {
  id: string;
  name: string;
}

/** Formats an amount of money for display. */
export function formatPrice(amount: number, currency?: string): string {
  return `${currency ?? '$'}${amount.toFixed(2)}`;
}
