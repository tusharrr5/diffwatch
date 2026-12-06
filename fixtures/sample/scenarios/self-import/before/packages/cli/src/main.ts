// A workspace sibling: imports the shop package by name, as pnpm would link it.
import { add } from 'fixture-shop';

export function total(prices: number[]): number {
  return prices.reduce((sum, price) => add(sum, price), 0);
}
