// A test by FOLDER only: no `.test.` suffix (like ky's test/*.ts). Imports math.ts directly,
// so before the fix it was listed as a consumer instead of a test.
import { multiply } from '../../src/lib/math';

if (multiply(2, 3) !== 6) throw new Error('multiply failed');
