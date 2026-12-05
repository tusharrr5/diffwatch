// A test only by the CONFIG pattern `checks/**/*.check.ts`. Reaches math.ts through report.ts.
import { lineTotal } from '../src/services/report';

if (lineTotal(2, 3) !== 6) throw new Error('lineTotal failed');
