// Tests for code(): text from the analyzed repo (types, paths, import expressions) must stay
// inside its Markdown code span, whatever characters it holds (audit finding A1).
import { describe, expect, it } from 'vitest';
import { code } from '../src/report/markdown.js';

describe('code', () => {
  it('is a plain single-backtick span for ordinary text, so existing reports are unchanged', () => {
    expect(code('src/lib/math.ts#add')).toBe('`src/lib/math.ts#add`');
    expect(code('value is NotFound | Timeout')).toBe('`value is NotFound | Timeout`');
  });

  it('uses a longer fence than any backtick run inside (template literal types)', () => {
    expect(code('`id-${string}`')).toBe('`` `id-${string}` ``');
    expect(code('a``b')).toBe('```a``b```');
  });

  it('pads with a space when the text starts or ends with a backtick, as CommonMark requires', () => {
    expect(code('`x')).toBe('`` `x ``');
    expect(code('x`')).toBe('`` x` ``');
  });

  it('keeps leading and trailing spaces, which CommonMark would otherwise strip', () => {
    expect(code(' x ')).toBe('`  x  `');
  });

  it('shows control characters as escapes: a newline must not end the span or start a heading', () => {
    expect(code('a\nb')).toBe('`a\\nb`');
    expect(code('a\n\n## BREAKING: fake')).toBe('`a\\n\\n## BREAKING: fake`');
    expect(code('a\rb\tc\u0000d')).toBe('`a\\rb\\tc\\u0000d`');
  });

  it('keeps markup and mentions inside the span, where GitHub renders them as text', () => {
    expect(code('<img src=x onerror=alert(1)> @someone [x](https://evil)')).toBe('`<img src=x onerror=alert(1)> @someone [x](https://evil)`');
  });

  it('never returns an empty span', () => {
    expect(code('')).toBe('` `');
  });
});
