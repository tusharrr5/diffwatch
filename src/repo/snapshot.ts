// Loads the analyzed repo, as it was at one commit, into an in-memory TypeScript project.
// Takes: repo path and a commit SHA. Returns: a Snapshot (ts-morph Project + list of code files).
// Files come from git's object store, so the target repo is never checked out or executed.
import { posix } from 'node:path';
import { Project, ts, type CompilerOptions, type SourceFile } from 'ts-morph';
import { isCodeFile } from '../git/categorize.js';
import { listFiles, readFiles } from '../git/readAtRef.js';

/** Every snapshot lives under this virtual folder inside ts-morph's in-memory file system. */
const ROOT = '/repo';

export type Snapshot = {
  sha: string;
  project: Project;
  /** Repo-relative paths of all JS/TS files at this commit, sorted. */
  codeFiles: string[];
};

export function loadSnapshot(repo: string, sha: string): Snapshot {
  const codeFiles = listFiles(repo, sha)
    .filter((path) => isCodeFile(path) && !path.split('/').includes('node_modules'))
    .sort();
  const texts = readFiles(repo, sha, [...codeFiles, 'tsconfig.json']);

  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: compilerOptionsFrom(texts.get('tsconfig.json')),
  });
  for (const path of codeFiles) {
    project.createSourceFile(toVirtualPath(path), texts.get(path) ?? '');
  }
  return { sha, project, codeFiles };
}

/**
 * Uses the repo's root tsconfig.json so path aliases resolve the way the repo's own
 * compiler resolves them. `extends` is not followed (see docs/decisions.md).
 */
function compilerOptionsFrom(tsconfigText: string | undefined): CompilerOptions {
  const defaults: CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  let options = defaults;
  if (tsconfigText !== undefined) {
    const json = ts.parseConfigFileTextToJson('tsconfig.json', tsconfigText).config as
      | { compilerOptions?: object }
      | undefined;
    options = ts.convertCompilerOptionsFromJson(json?.compilerOptions ?? {}, ROOT).options;
  }
  return {
    ...options,
    allowJs: true, // JS files are part of the import graph too
    noEmit: true,
    // `paths` without `baseUrl` are relative to the tsconfig's folder. The compiler normally
    // records that folder here when it reads a tsconfig itself; we parsed it by hand.
    pathsBasePath: ROOT,
  };
}

export function toVirtualPath(repoPath: string): string {
  return `${ROOT}/${repoPath}`;
}

/** Converts a virtual path back to repo-relative, or undefined if it is outside the repo (e.g. a lib file). */
export function toRepoPath(virtualPath: string): string | undefined {
  return virtualPath.startsWith(`${ROOT}/`) ? virtualPath.slice(ROOT.length + 1) : undefined;
}

export function getSourceFile(snapshot: Snapshot, repoPath: string): SourceFile | undefined {
  return snapshot.project.getSourceFile(toVirtualPath(repoPath));
}

/**
 * Adds the BASE text of a changed file to the HEAD program, next to the head file
 * (`src/a.ts` -> `src/a.__diffwatch_base__.ts`), so its relative imports resolve the same way.
 * Types from two programs can't be compared; inside one program the checker can tell whether
 * the old type fits the new one (decision #30). Nothing imports the copy, so head files are unaffected.
 */
export function addBaseCopy(head: Snapshot, repoPath: string, baseText: string): SourceFile {
  const extension = /(\.d)?\.[cm]?[jt]sx?$/.exec(repoPath)?.[0] ?? '';
  const copyPath = `${repoPath.slice(0, repoPath.length - extension.length)}.__diffwatch_base__${extension}`;
  return head.project.createSourceFile(toVirtualPath(posix.normalize(copyPath)), baseText, { overwrite: true });
}
