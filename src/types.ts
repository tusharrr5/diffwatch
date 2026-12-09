// Shared data types for the DiffWatch pipeline.
//
// Each pipeline step takes plain data and returns plain data, so every step can be
// tested on its own. The flow is:
//   FileChange[] -> ChangedExport[] -> ContractChange[] -> Consumer[] / TestHit[] -> Report

// ---------------------------------------------------------------------------
// Step 1: Diff
// ---------------------------------------------------------------------------

/** A block of lines in one version of a file. 1-based and inclusive on both ends. */
export type LineRange = { start: number; end: number };

/**
 * How DiffWatch treats a changed file:
 * - source:   JS/TS code we can parse and trace through the import graph
 * - test:     a test file (still traced, but reported as a test, not a consumer)
 * - global:   package.json, lockfiles, tsconfig*.json: can affect anything, so we don't pretend to trace it
 * - untraced: non-JS files (CSS, JSON, .env, ...) that we cannot follow through imports
 * - docs:     prose (README.md, CHANGELOG.md, *.txt): cannot change behaviour, so it's ignored
 */
export type FileCategory = 'source' | 'test' | 'global' | 'untraced' | 'docs';

export type FileChange = {
  /** Path at head, or at base if the file was deleted. Relative to the repo root, with forward slashes. */
  path: string;
  /** Only set when git detected a rename. */
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** Lines changed or removed in base. Needed because a removed export exists only in base. */
  baseRanges: LineRange[];
  /** Lines changed or added in head. */
  headRanges: LineRange[];
  category: FileCategory;
};

// ---------------------------------------------------------------------------
// Steps 2–3: Changed exports and their contract changes
// ---------------------------------------------------------------------------

export type SymbolKind = 'function' | 'class' | 'interface' | 'type' | 'enum' | 'const' | 'variable';

/** Ordered from most to least severe, so "worst severity" is easy to compute. */
export type Severity = 'breaking' | 'possibly-breaking' | 'non-breaking';

export type ChangedExport = {
  file: string;
  /** The name other files import (the OLD name if renamed). 'default' for a default export. */
  name: string;
  kind: SymbolKind;
  /**
   * 'renamed' = in one file, one export disappeared and one appeared with the same kind
   * and the same signature. Anything less certain stays a separate remove + add.
   */
  status: 'added' | 'removed' | 'modified' | 'renamed';
  /** Only set when status is 'renamed'. */
  newName?: string;
  /**
   * Only set for an INDIRECT finding: this export's own code didn't change, but it uses these
   * same-file exports, which did (e.g. `interface Options extends KyOptions`). Sorted.
   */
  indirectVia?: string[];
  baseSignature?: string;
  headSignature?: string;
};

/**
 * The rule a contract change matched. Each rule has a fixed severity.
 * The order of this list is also the order `changes` are sorted in a Finding.
 */
export type ContractRule =
  | 'export-removed'
  | 'export-renamed'
  | 'param-removed'
  | 'param-added-required'
  | 'param-made-required'
  | 'param-added-optional'
  | 'param-made-optional'
  | 'param-type-changed'
  | 'return-type-changed'
  | 'member-removed'
  | 'member-added-required'
  | 'member-added-optional'
  | 'member-type-changed'
  | 'type-changed'
  | 'body-only'
  | 'internal-helper-changed'
  | 'uses-changed-export';

export type ContractChange = {
  rule: ContractRule;
  severity: Severity;
  /** One human-readable sentence, e.g. "parameter `opts` is now required". */
  detail: string;
};

// ---------------------------------------------------------------------------
// Steps 4–5: Who is affected, and the evidence
// ---------------------------------------------------------------------------

/**
 * One hop in a dependency path. The name is recorded per file because barrels can
 * rename exports (`export { add as sum }`).
 * - origin:   the file that declares the changed export
 * - barrel:   a file whose statements are ALL re-exports; shown, but not counted as a hop
 * - importer: any other file that imports it
 */
export type PathStep = {
  file: string;
  name: string;
  role: 'origin' | 'barrel' | 'importer';
  /** The import string as written in that file, e.g. '@lib/math'. Not set on the origin. */
  specifier?: string;
};

/**
 * - needs-review:  untouched by this PR and still depends on the old contract
 * - updated-in-pr: this PR changed the lines where the file uses the export
 *                  (its import line or a call site), not just any line in the file
 */
export type ConsumerStatus = 'needs-review' | 'updated-in-pr';

export type Consumer = {
  file: string;
  /**
   * Evidence, from the origin to this file. If several paths exist: fewest importer hops,
   * then fewest steps, then first by joined `file#name` (see src/graph/paths.ts).
   */
  path: PathStep[];
  status: ConsumerStatus;
  /**
   * Only set when the file doesn't confirmably use the export here (decisions #65, #72):
   * - re-exports:   it passes the export on (`export { x } from`, `export * as ns from`) without using
   *                 it; certain exposure, not uncertainty. Removing or renaming the export breaks the
   *                 re-export; files importing it from here are listed in their own right
   * It took a namespace or module that contains the export, and then:
   * - potential:    a part of it that contains the export escapes (`register(z.core)`)
   * - whole-module: the whole namespace escapes (`use(z)`, `{ ...z }`, `typeof z`)
   * - unresolved:   it reads a member chosen at run time (`z[key]`), or aliases too deep to follow
   * Absent: confirmed, the file names the export or reaches it by a static access (`z.core.memoizer`).
   */
  usage?: 're-exports' | 'potential' | 'whole-module' | 'unresolved';
  /** Where and why, e.g. "the namespace `z` is used as a whole at line 12, so any of its exports may be used". */
  usageDetail?: string;
};

export type TestHit = Consumer & {
  /**
   * True if the test imports the changed export by name (through barrels and re-exports), or
   * takes a namespace and its use of the name is confirmed (`z.string()`, decision #69). False if
   * it only reaches the changed file through other imports, or takes a namespace that only might
   * reach the name (used as a whole, or indexed at run time). Ranked first (decisions #33, #40).
   */
  importsChangedName: boolean;
  /**
   * Only set when the test is the changed file's own by convention: same name up to the first dot
   * (`sse.test.tsx` for `sse.ts`), in the same folder or a `test`, `tests` or `__tests__` folder
   * directly inside it. Ranked second (decision #45).
   */
  colocated?: true;
  /**
   * Only set when the test's file name shares a word with the changed export or its file
   * (`intersection.test.ts` and `$ZodIntersection` -> "intersection"). Ranked third (decisions #40, #45).
   */
  nameMatch?: string;
  /** Number of 'importer' steps in the path. Barrels don't count. Lower = run first. */
  distance: number;
};

// ---------------------------------------------------------------------------
// Step 6: The report
// ---------------------------------------------------------------------------

/**
 * Everything about one changed export. `severity` describes the CONTRACT, so it stays
 * 'breaking' even when every consumer here is updated: code outside this repo may still break.
 */
export type Finding = {
  /** `${file}#${name}`: stable across runs, so reports can be diffed. */
  id: string;
  export: ChangedExport;
  /** The worst severity among `changes`. */
  severity: Severity;
  /**
   * Only set on an internal breaking change whose every caller (importing file, or test importing
   * it by name) was updated in this PR, at least one. It can't break anything, so the summary
   * counts it apart from `breaking`; `severity` stays 'breaking' because the contract did (decision #52).
   */
  callersUpdated?: true;
  changes: ContractChange[];
  /**
   * public: an entry point in the package's package.json re-exports it, so users outside the repo
   * may depend on it. internal: nothing published exports it (or the package publishes nothing).
   * unknown: package.json names entry points, but none could be mapped to a source file (decision #34).
   * Also public: a same-file export that a public export names in its types (decision #37).
   */
  visibility: 'public' | 'internal' | 'unknown';
  /** Evidence for 'public': the re-export path from the export (or from publicThrough[0]) to the entry point. */
  publicVia?: PathStep[];
  /**
   * Only set when it is public through another export's types: the chain of same-file exports
   * from the published one down to this one, e.g. ["Options", "HttpMethod"] (decision #37).
   */
  publicThrough?: string[];
  consumers: Consumer[];
  tests: TestHit[];
};

export type GitRefInfo = { ref: string; sha: string };

/**
 * The full output of one analysis. No timestamps or absolute paths, and every list is
 * sorted, so the same input always gives byte-identical JSON. Sort keys:
 *   findings      export.file, then export.name
 *   changes       ContractRule order, then detail
 *   consumers     file
 *   tests         importsChangedName first, then distance, then file
 *   globalImpact  file
 *   untraced      file, then line (missing = 0), then reason
 *   hiddenMentionOnly  id
 *   hiddenCovered      id
 *   addedExports       id
 */
/**
 * A resource limit the analysis hit (decision #61). `effect` says what may be missing from the
 * report because of it; `files` names the files involved (at most 20, sorted).
 */
export type LimitHit = {
  limit: 'file-size' | 'file-count' | 'snapshot-size' | 'timeout' | 'memory';
  detail: string;
  effect: string;
  files?: string[];
};

export type Report = {
  schemaVersion: 1;
  /**
   * Present only when a resource limit was hit: the report is then incomplete, and findings may
   * be missing. Never read an incomplete report as "nothing breaks".
   */
  incomplete?: LimitHit[];
  base: GitRefInfo;
  head: GitRefInfo;
  findings: Finding[];
  /** Changes that can affect the whole repo (package.json, lockfiles, tsconfig*.json). */
  globalImpact: { file: string; reason: string }[];
  /**
   * Places we cannot see through: changed non-JS files, and dynamic imports that could
   * reach a changed file (their fixed prefix matches it, or they have no fixed prefix).
   */
  untraced: { file: string; line?: number; reason: string }[];
  /**
   * Ids of findings left out because they only NAME a changed type in their own types: same
   * signature, nothing they run is affected (decision #35). Present only when not empty;
   * `--show-mentions` reports them as findings instead.
   */
  hiddenMentionOnly?: string[];
  /**
   * Ids of findings left out because they add nothing: same signature, and every file and test
   * they reach is listed by the changed export they use (decision #41). Present only when not
   * empty; `--show-hidden` reports them as findings instead.
   */
  /** Only with `--risk` (decision #76): a review-risk heuristic, kept apart from the contract findings. */
  risk?: import('./risk/assess.js').RiskAssessment;
  /** Only with `--explain` (decision #78): plain-words lines, AI-worded only where they passed the checks. */
  explanations?: import('./explain/grounded.js').ExplainOutcome;
  hiddenCovered?: string[];
  /**
   * Ids of exports that are new in this PR (not one half of a rename). No finding: nothing can
   * depend on them yet (decision #16). Listed so the new API surface is visible (decision #42).
   */
  addedExports?: string[];
  summary: {
    breaking: number;
    possiblyBreaking: number;
    nonBreaking: number;
    filesChanged: number;
    /** Breaking findings with `callersUpdated`, not counted in `breaking`. Present only when not 0. */
    breakingCallersUpdated?: number;
  };
};
