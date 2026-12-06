// Far away, no name match; sorts first by path.
import { basicAuth } from '../../src/auth';

if (basicAuth('', '')) throw new Error('basicAuth is broken');
