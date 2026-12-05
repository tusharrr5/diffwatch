// Route: imports VIA THE BARREL (src/lib/index.ts).
// Barrels don't count as a hop, so distance from format.ts = 1 and from math.ts = 1.
import { times, type User } from '../src/lib';

const user: User = { id: 'u1', name: 'Asha' };
if (user.name !== 'Asha') throw new Error('user failed');
if (times(3, 4) !== 12) throw new Error('times failed');
