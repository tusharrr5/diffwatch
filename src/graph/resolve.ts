// Turns an import string ('./math', '@lib/math', '../lib') into a repo file.
// Takes: a Snapshot. Returns: a resolver function (fromFile, specifier) -> repo path | undefined.
// Uses TypeScript's own module resolution, so aliases, index files and `.js`->`.ts` match the compiler.
// When that finds nothing, a bare import naming a package in the repo goes through its package.json (decision #39).
import { ts } from 'ts-morph';
import { resolvePackageImport, type Package } from '../repo/entryPoints.js';
import { toRepoPath, toVirtualPath, type Snapshot } from '../repo/snapshot.js';

export type Resolver = (fromFile: string, specifier: string) => string | undefined;

export function createResolver(snapshot: Snapshot, packages: Package[] = []): Resolver {
  const code = new Set(snapshot.codeFiles);
  const options = snapshot.project.getCompilerOptions();
  const host = snapshot.project.getModuleResolutionHost();
  // The cache makes resolving the same folder/specifier pairs again nearly free on big repos.
  const cache = ts.createModuleResolutionCache('/', (name) => name, options);

  return (fromFile, specifier) => {
    const { resolvedModule } = ts.resolveModuleName(specifier, toVirtualPath(fromFile), options, host, cache);
    // Packages from node_modules are outside the repo's own code (and never installed anyway).
    // But `import … from 'zod/v4'` inside zod, or from a workspace sibling, is the repo's own code:
    // nothing is installed, so TypeScript can't follow it; the package.json can (decision #39).
    if (resolvedModule === undefined || resolvedModule.isExternalLibraryImport) return resolvePackageImport(packages, specifier, code);
    return toRepoPath(resolvedModule.resolvedFileName);
  };
}
