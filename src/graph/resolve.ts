// Turns an import string ('./math', '@lib/math', '../lib') into a repo file.
// Takes: a Snapshot. Returns: a resolver function (fromFile, specifier) -> repo path | undefined.
// Uses TypeScript's own module resolution, so aliases, index files and `.js`->`.ts` match the compiler.
import { ts } from 'ts-morph';
import { toRepoPath, toVirtualPath, type Snapshot } from '../repo/snapshot.js';

export type Resolver = (fromFile: string, specifier: string) => string | undefined;

export function createResolver(snapshot: Snapshot): Resolver {
  const options = snapshot.project.getCompilerOptions();
  const host = snapshot.project.getModuleResolutionHost();
  // The cache makes resolving the same folder/specifier pairs again nearly free on big repos.
  const cache = ts.createModuleResolutionCache('/', (name) => name, options);

  return (fromFile, specifier) => {
    const { resolvedModule } = ts.resolveModuleName(specifier, toVirtualPath(fromFile), options, host, cache);
    // Packages from node_modules are outside the repo's own code (and never installed anyway).
    if (resolvedModule === undefined || resolvedModule.isExternalLibraryImport) return undefined;
    return toRepoPath(resolvedModule.resolvedFileName);
  };
}
