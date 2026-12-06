import { validEmail } from '../src/services/signup';

if (!validEmail('a@b')) throw new Error('validEmail is broken');
