// Its file name matches the changed file, but it only imports describeCircle.
import { describeCircle } from '../src/geo/describe';

if (describeCircle(1) !== 'area 3.14') throw new Error('describeCircle is broken');
