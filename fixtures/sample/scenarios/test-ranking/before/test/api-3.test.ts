// Imports only `percent`: reaches clamp through index.ts at file level (distance 2).
import { percent } from '../src/api';

if (percent(3) !== '3%') throw new Error('percent failed');
