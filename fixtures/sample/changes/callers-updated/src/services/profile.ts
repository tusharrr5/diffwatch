// Imports through the barrel; formatCurrency and User arrive via `export *`.
import { formatCurrency, type User } from '../lib';

export function describeUser(user: User, balance: number): string {
  return `${user.name} (${user.id}) owes ${formatCurrency(balance)}`;
}
