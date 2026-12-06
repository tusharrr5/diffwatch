// Imports a subpath export of the package by its own name.
import { add } from 'fixture-shop/math';

if (add(2, 2) !== 4) throw new Error('add is broken');
