// Benchmark sets by name. Takes: a set name. Returns: [{ name, path }] with paths relative to bench/.
// dev and heldout are listed in consumer-sets.json; heldout2 is whatever bench/eligible.mjs chose
// from the registered candidates (bench/heldout2.json), so it is never edited by hand.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

export function loadSet(setName) {
  if (setName === 'heldout2') {
    const file = posix.join(HERE, 'results', 'heldout2-eligibility.json');
    if (!existsSync(file)) throw new Error('run `node bench/eligible.mjs` first');
    return JSON.parse(readFileSync(file, 'utf8')).chosen.map((name) => ({ name, path: `repos/heldout2/${name.replace('/', '__')}` }));
  }
  return JSON.parse(readFileSync(posix.join(HERE, 'consumer-sets.json'), 'utf8')).sets[setName];
}
