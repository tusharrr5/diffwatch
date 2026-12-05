export interface User {
  id: string;
  name: string;
  email: string;
}

/** Formats an amount of money for display. */
export function formatPrice(amount: number): string {
  return `$${amount.toFixed(2)}`;
}
