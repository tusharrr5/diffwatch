// Sanity checks on the fixture itself. If these fail, every analyzer test built on the
// fixture would be meaningless, so they run first and fail loudly.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ts } from 'ts-morph';
import { describe, expect, inject, it } from 'vitest';
import { BUILD_SCRIPT } from './global-setup.js';

const git = (repo: string, ...args: string[]): string =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

// Which files each change tag is expected to touch, relative to `base`.
const EXPECTED_CHANGED_FILES: Record<string, string[]> = {
  'added-exports': ['src/lib/math.ts', 'src/lib/stats.ts'],
  'callers-updated': ['src/lib/format.ts', 'src/services/profile.ts'],
  'comment-only': ['src/lib/math.ts'],
  'config-change': ['.diffwatch.yml'],
  'css-change': ['src/styles.css'],
  'docs-change': ['README.md', 'docs/guide.md'],
  'global-config': ['package.json'],
  'interface-field': ['src/lib/format.ts'],
  'internal-helper': ['src/lib/math.ts'],
  'optional-param': ['src/lib/format.ts'],
  'plugin-change': ['src/plugins/greeter.ts'],
  'rename-export': ['src/lib/format.ts'],
  'return-type': ['src/lib/math.ts'],
};

// Scenarios: a setup commit (`<tag>-before`) then the change (`<tag>`). Files each one touches.
const SCENARIOS: Record<string, { before: string[]; after: string[] }> = {
  'call-signatures': { before: ['src/lib/hooks.ts'], after: ['src/lib/hooks.ts'] },
  'same-file-dependent': {
    before: ['src/lib/pricing.ts', 'src/services/checkout.ts', 'test/checkout.test.ts'],
    after: ['src/lib/pricing.ts'],
  },
  variance: { before: ['src/lib/request.ts'], after: ['src/lib/request.ts'] },
  'variance-both': { before: ['src/lib/settings.ts'], after: ['src/lib/settings.ts'] },
  'alias-names': { before: ['src/lib/hook-state.ts', 'src/lib/request-types.ts'], after: ['src/lib/hook-state.ts'] },
  'public-api': { before: ['package.json'], after: ['src/lib/math.ts'] },
  'colocated-test': {
    before: ['adapters/auth.test.ts', 'adapters/aws/index.test.ts', 'src/auth/index.test.ts', 'src/auth/index.ts'],
    after: ['src/auth/index.ts'],
  },
  'config-entry-points': { before: ['.diffwatch.yml'], after: ['src/lib/math.ts'] },
  'covered-cascade': {
    before: ['src/lib/rules.ts', 'src/services/form.ts', 'src/services/signup.ts', 'test/form.test.ts', 'test/signup.test.ts'],
    after: ['src/lib/rules.ts'],
  },
  'self-import': {
    before: ['package.json', 'packages/cli/package.json', 'packages/cli/src/main.ts', 'test/self-math.test.ts', 'test/self-root.test.ts'],
    after: ['src/lib/math.ts'],
  },
  'test-name-match': {
    before: [
      'src/geo/circle.ts',
      'src/geo/describe.ts',
      'src/geo/index.ts',
      'test/a-geo.test.ts',
      'test/a-other.test.ts',
      'test/b-named.test.ts',
      'test/circle.test.ts',
    ],
    after: ['src/geo/circle.ts'],
  },
  'tuple-append': { before: ['src/lib/methods.ts'], after: ['src/lib/methods.ts'] },
  'public-surface': {
    before: ['package.json', 'src/utils/slug.ts', 'src/utils/text/trim.ts', 'src/widgets/index.ts', 'src/widgets/widget.ts', 'test/slug.test.ts', 'test/widget.test.ts'],
    after: ['src/utils/slug.ts', 'src/utils/text/trim.ts', 'src/widgets/widget.ts'],
  },
  'public-type-chain': {
    before: ['package.json', 'src/lib/fetch-options.ts', 'src/lib/index.ts'],
    after: ['src/lib/fetch-options.ts'],
  },
  'test-ranking': {
    before: [
      'src/api/index.ts',
      'src/api/range.ts',
      'test/api-1.test.ts',
      'test/api-2.test.ts',
      'test/api-3.test.ts',
      'test/api-4.test.ts',
      'test/api-5.test.ts',
      'test/api-6.test.ts',
      'test/z-clamp.test.ts',
    ],
    after: ['src/api/range.ts'],
  },
  'module-augmentation': {
    before: ['src/lib/registry-extra.ts', 'src/lib/registry.ts'],
    after: ['src/lib/registry-extra.ts', 'src/lib/registry.ts'],
  },
  'test-detection': {
    before: ['checks/report.check.ts', 'test/integration/math-check.ts', 'vitest.config.ts'],
    after: ['src/lib/math.ts'],
  },
};

describe('fixture repo', () => {
  const repo = inject('fixtureRepo');

  it('has a base tag plus exactly one tag per known change', () => {
    const tags = git(repo, 'tag', '--list').split('\n').sort();
    const scenarioTags = Object.keys(SCENARIOS).flatMap((tag) => [tag, `${tag}-before`]);
    expect(tags).toEqual(['base', ...Object.keys(EXPECTED_CHANGED_FILES), ...scenarioTags].sort());
  });

  it.each(Object.entries(SCENARIOS))('scenario %s is a setup commit then one change', (tag, files) => {
    expect(git(repo, 'diff', '--name-only', 'base', `${tag}-before`).split('\n')).toEqual(files.before);
    expect(git(repo, 'diff', '--name-only', `${tag}-before`, tag).split('\n')).toEqual(files.after);
    expect(git(repo, 'rev-parse', `${tag}-before~1`)).toBe(git(repo, 'rev-parse', 'base'));
    expect(git(repo, 'rev-parse', `${tag}~1`)).toBe(git(repo, 'rev-parse', `${tag}-before`));
  });

  it.each(Object.entries(EXPECTED_CHANGED_FILES))('%s touches only its own files', (tag, files) => {
    expect(git(repo, 'diff', '--name-only', 'base', tag).split('\n')).toEqual(files);
    // One commit on top of base, not stacked on another change.
    expect(git(repo, 'rev-parse', `${tag}~1`)).toBe(git(repo, 'rev-parse', 'base'));
  });

  it('produces identical commit SHAs on every build', () => {
    const second = mkdtempSync(join(tmpdir(), 'diffwatch-fixture-'));
    try {
      execFileSync(BUILD_SCRIPT, [second], { stdio: 'pipe' });
      const shas = (r: string) => git(r, 'show-ref', '--tags');
      expect(shas(second)).toBe(shas(repo));
    } finally {
      rmSync(second, { recursive: true, force: true });
    }
  });
});

describe('toolchain', () => {
  // tsc and the analyzer must agree on types, so the pinned `typescript` has to be the
  // same version ts-morph bundles. This fails if a dependency upgrade lets them drift.
  it('pins typescript to the version ts-morph bundles', () => {
    const require = createRequire(import.meta.url);
    const installed = (require('typescript/package.json') as { version: string }).version;
    expect(installed).toBe(ts.version);
  });
});
