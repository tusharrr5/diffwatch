// `times` is `multiply`, renamed by the barrel.
import { times } from '../lib';

export function lineTotal(price: number, quantity: number): number {
  return times(price, quantity);
}
