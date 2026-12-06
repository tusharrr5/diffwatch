import { validName } from '../src/services/form';

if (!validName('ada')) throw new Error('validName is broken');
