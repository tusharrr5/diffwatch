// Imports `clamp` itself through index.ts: also distance 2, but it names the changed export,
// so it must be ranked first even though its path sorts last.
import { clamp } from '../src/api';

if (clamp(150) !== 100) throw new Error('clamp failed');
