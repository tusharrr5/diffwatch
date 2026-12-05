import { finalPrice, freeShippingLabel, type DisplayOptions } from '../lib/pricing';

export function checkoutLine(amount: number, options: DisplayOptions): string {
  return `${options.label}: ${finalPrice(amount, 0.1)} ${options.currency} (${freeShippingLabel()})`;
}
