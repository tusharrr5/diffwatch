// Far away, but its file name shares "auth" with basicAuth.
import { basicAuth } from '../src/auth';

if (basicAuth('x', 'y')) throw new Error('basicAuth is broken');
