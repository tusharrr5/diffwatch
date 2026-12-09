// Unit tests for how the text report separates certain from uncertain impact (decision #72):
// the "Affected files" heading breaks the count down whenever not every file is a confirmed use.
import { describe, expect, it } from 'vitest';
import { countByCertainty } from '../src/report/text.js';
import type { Consumer } from '../src/types.js';

const consumer = (file: string, usage?: Consumer['usage']): Consumer => ({
  file,
  path: [{ file: 'a.ts', name: 'x', role: 'origin' }],
  status: 'needs-review',
  ...(usage === undefined ? {} : { usage }),
});

describe('countByCertainty', () => {
  it('all confirmed: just the number, as before', () => {
    expect(countByCertainty([consumer('b.ts'), consumer('c.ts')])).toBe('2');
  });

  it('none: 0', () => {
    expect(countByCertainty([])).toBe('0');
  });

  it('mixed: confirmed first, then exposure, then the uncertain kinds, each counted once', () => {
    const list = [
      consumer('b.ts'), consumer('c.ts', 're-exports'), consumer('d.ts', 'potential'),
      consumer('e.ts', 'whole-module'), consumer('f.ts', 'unresolved'), consumer('g.ts'),
    ];
    expect(countByCertainty(list)).toBe('6: 2 confirmed, 1 re-export it, 2 may use it, 1 unknown use');
  });

  it('nothing confirmed is never shown as a bare number', () => {
    expect(countByCertainty([consumer('b.ts', 'whole-module')])).toBe('1: 1 may use it');
  });
});
