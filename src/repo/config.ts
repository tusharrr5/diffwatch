// Reads `.diffwatch.yml` from the repo at one commit: settings a repo can give DiffWatch (decision #47).
// Takes: repo path and a commit SHA. Returns: the parsed settings ({} when there is no file).
// The file is parsed as data only (the `yaml` package never runs code); a malformed file is an error.
import { parse } from 'yaml';
import { readFile } from '../git/readAtRef.js';

export const CONFIG_FILE = '.diffwatch.yml';

export type Config = {
  /** Repo-relative paths or globs of the files users import; replaces package.json's entry points. */
  entryPoints?: string[];
};

export function loadConfig(repo: string, sha: string): Config {
  const text = readFile(repo, sha, CONFIG_FILE);
  return text === undefined ? {} : parseConfig(text);
}

/** Pure, so it is unit-tested without a git repo. Throws with a message naming the problem. */
export function parseConfig(text: string): Config {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    throw new Error(`${CONFIG_FILE} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (data === null || data === undefined) return {};
  if (typeof data !== 'object' || Array.isArray(data)) throw new Error(`${CONFIG_FILE} must be a mapping (key: value)`);
  const config: Config = {};
  for (const [key, value] of Object.entries(data)) {
    if (key !== 'entryPoints') throw new Error(`${CONFIG_FILE}: unknown setting \`${key}\` (known: entryPoints)`);
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
      throw new Error(`${CONFIG_FILE}: \`entryPoints\` must be a list of paths or globs`);
    }
    config.entryPoints = value;
  }
  return config;
}
