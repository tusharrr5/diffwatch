// Route: imports src/lib/math.ts DIRECTLY.
// Distance from math.ts = 1.
import { add, average } from '../src/lib/math';

if (add(2, 3) !== 5) throw new Error('add failed');
if (average([1, 2, 4]) !== 2.33) throw new Error('average failed');
