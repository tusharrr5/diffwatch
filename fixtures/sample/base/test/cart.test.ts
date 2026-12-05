// Route: imports src/services/cart.ts DIRECTLY; cart.ts imports math.ts via the @lib alias.
// Distance from math.ts = 2 (cart.ts, then this test).
import { cartTotal } from '../src/services/cart';

if (cartTotal([{ price: 2, quantity: 3 }]) !== 6) throw new Error('cartTotal failed');
