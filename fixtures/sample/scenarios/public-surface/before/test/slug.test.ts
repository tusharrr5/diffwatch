// Imports through the pattern export by package name.
import { slugify } from 'fixture-shop/utils/slug';

if (slugify(' Hello World ') !== 'hello-world') throw new Error('slugify is broken');
