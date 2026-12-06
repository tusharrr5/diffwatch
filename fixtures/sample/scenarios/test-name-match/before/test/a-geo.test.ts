// Takes the whole barrel as a namespace, like zod's `import * as z`: it does not name circleArea.
import * as geo from '../src/geo';

if (geo.circleArea(1) <= 3) throw new Error('circleArea is broken');
