// End-to-end tests for `diffwatch surface`: what each package publishes, mapped to source files.
// The expected reports in fixtures/expected-surface/ are the spec, written before the code.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { analyzeSurface } from '../src/surface.js';

const repo = inject('fixtureRepo');
const expectedFor = (ref: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, `../fixtures/expected-surface/${ref}.json`), 'utf8'));

describe('surface', () => {
  it.each(['public-surface-before', 'config-entry-points-before'])('matches the expected surface report for %s', (ref) => {
    expect(analyzeSurface({ repo, ref })).toStrictEqual(expectedFor(ref));
  });
});
