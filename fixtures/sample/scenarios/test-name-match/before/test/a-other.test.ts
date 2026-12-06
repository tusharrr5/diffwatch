// Reaches the change through describe.ts, like circle.test.ts, but its name matches nothing.
import { describeCircle } from '../src/geo/describe';

if (!describeCircle(2).startsWith('area')) throw new Error('describeCircle is broken');
