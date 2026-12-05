import { cartTotal } from './services/cart';
import { describeUser } from './services/profile';

export function main(): string {
  const total = cartTotal([{ price: 2.5, quantity: 4 }]);
  return describeUser({ id: 'u1', name: 'Asha' }, total);
}
