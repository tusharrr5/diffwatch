// Route: imports src/services/profile.ts DIRECTLY; profile.ts imports format.ts via the barrel.
// Distance from format.ts = 2 (profile.ts, then this test; the barrel is not counted).
import { describeUser } from '../src/services/profile';

if (!describeUser({ id: 'u2', name: 'Ravi' }, 5).includes('$5.00')) throw new Error('describeUser failed');
