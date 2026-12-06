// The colocated test: same folder as the code it tests. Its name ("index") matches nothing.
import { basicAuth } from '.';

if (!basicAuth('admin', 'secret')) throw new Error('basicAuth is broken');
