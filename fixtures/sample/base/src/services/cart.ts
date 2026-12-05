// Imports through the tsconfig path alias, not a relative path.
import { add } from '@lib/math';

export type CartItem = { price: number; quantity: number };

export function cartTotal(items: CartItem[]): number {
  return items.reduce((total, item) => add(total, item.price * item.quantity), 0);
}
