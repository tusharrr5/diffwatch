// Imports through the barrel; formatPrice and User arrive via `export *`.
import { formatPrice, type User } from '../lib';

export function describeUser(user: User, balance: number): string {
  return `${user.name} (${user.id}) owes ${formatPrice(balance)}`;
}
