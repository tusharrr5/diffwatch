export interface User {
  id: string;
  name: string;
}

/** Formats an amount of money for display. */
export function formatCurrency(amount: number): string {
  return `$${amount.toFixed(2)}`;
}
