// Which sessions belong to this project, and which of them a person speaks in.
//
// A session belongs to the project when its recorded cwd
// - belongs to the same repository: the git common dir of the repository around the cwd is the ledger
//   root's. Plain subfolders and every worktree pass; a separate repository below the root (repo/child,
//   a submodule) and a sibling (`repo-private`) do not, whatever their path looks like; or
// - is inside a configured folder that is not part of this repository (`session_paths`, `human_session_paths`):
//   an intentional addition, so another repository listed there counts. A configured folder inside this
//   repository (e.g. ".") adds nothing beyond the first rule.
// Paths are compared as written and as real paths (macOS /tmp is /private/tmp), on path boundaries.
//
// `human_session_paths`, when configured, narrows whose "user" messages count as the person's: in a
// multi-agent setup a worker's "user" turn is a brief pasted by an orchestrator. Only explicit settings
// decide this, never the wording of a message. Unset means every session of the project counts (as before).
//
// Settings: <root>/<STORE_DIR>/config.json (committed) and config.local.json (gitignored), merged by union.

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { STORE_DIR } from "../name.ts";

export const CONFIG_FILE = "config.json";
export const LOCAL_CONFIG_FILE = "config.local.json";
const CONFIG_KEYS = ["session_paths", "human_session_paths"] as const;
const MAX_PATHS = 20;
const MAX_PATH_CHARS = 300;

export interface ScopeOptions {
  /** what `~` expands to (tests pass a fixture folder) */
  home?: string;
}

export interface ProjectScope {
  readonly root: string;
  /** folders whose sessions are likely this project's: root, linked worktrees, configured paths (a listing shortcut; `contains` decides) */
  readonly roots: readonly string[];
  /** null when every session of the project counts as the person's */
  readonly human: readonly string[] | null;
  /** set when a config file cannot be used; then no log message counts as the user's */
  readonly problem: string | undefined;
  contains(cwd: string): boolean;
  /** the repository itself (a worktree included), not a configured extra folder: where its own ledger is */
  inRepository(cwd: string): boolean;
  isHuman(cwd: string): boolean;
}

// ── git ──

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The git dir a `.git` entry at `dir` points to: the folder itself, or the `gitdir:` of a worktree's `.git` file. */
function gitDirAt(dir: string): string | null {
  const dotGit = join(dir, ".git");
  let st;
  try {
    st = statSync(dotGit);
  } catch {
    return null;
  }
  if (st.isDirectory()) return dotGit;
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
    return m ? resolve(dir, m[1]!) : null;
  } catch {
    return null;
  }
}

/**
 * Git common dir of the repository around `start` (shared by all its worktrees), or null outside a
 * repository. Read from files (`.git`, `commondir`); git itself is not run.
 */
export function gitCommonDir(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    const gitDir = gitDirAt(dir);
    if (gitDir) {
      try {
        return real(resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim()));
      } catch {
        return real(gitDir); // a main worktree (or a submodule, which has its own common dir)
      }
    }
    if (existsEntry(join(dir, ".git"))) return null; // a `.git` entry we cannot follow
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function existsEntry(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The main worktree of the repository whose root is `repoRoot`, or null (bare repository, moved, unreadable). */
export function mainWorktree(repoRoot: string): string | null {
  const common = gitCommonDir(repoRoot);
  if (!common || basename(common) !== ".git") return null;
  const main = dirname(common);
  return gitDirAt(main) && real(gitDirAt(main)!) === common ? main : null;
}

/** Where the shared ledger of the repository at `repoRoot` lives: its main worktree, kept in the caller's spelling when it is the same folder. */
export function ledgerHome(repoRoot: string): string {
  const main = mainWorktree(repoRoot);
  return main && main !== real(repoRoot) ? main : repoRoot;
}

/** Linked worktree folders registered in a common dir (`worktrees/<name>/gitdir` names each one's `.git` file). */
function linkedWorktrees(common: string): string[] {
  const out: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(join(common, "worktrees"));
  } catch {
    return out;
  }
  for (const name of names) {
    try {
      const target = readFileSync(join(common, "worktrees", name, "gitdir"), "utf8").trim();
      if (target) out.push(dirname(resolve(common, "worktrees", name, target)));
    } catch {
      // a half-removed worktree entry
    }
  }
  return out;
}

// ── paths ──

/** A folder as written and as its real path (they differ under symlinks such as macOS /tmp). */
export function pathForms(base: string): string[] {
  return [...new Set([resolve(base), real(base)])];
}

/** True when `cwd` is `base` or inside it (path boundary, not string prefix); both are also compared by their real paths. */
export function within(cwd: string, base: string): boolean {
  if (!cwd || !base) return false;
  const bases = pathForms(base);
  for (const c of pathForms(cwd)) {
    for (const b of bases) if (c === b || c.startsWith(b.endsWith(sep) ? b : b + sep)) return true;
  }
  return false;
}

// ── settings ──

export interface ScopeConfig {
  session_paths: string[];
  human_session_paths: string[] | null;
}

class ConfigError extends Error {}

function readConfigFile(path: string, name: string): Partial<Record<(typeof CONFIG_KEYS)[number], string[]>> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new ConfigError(`${name}: cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ConfigError(`${name}: not valid JSON`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new ConfigError(`${name}: must be a JSON object`);
  const out: Partial<Record<(typeof CONFIG_KEYS)[number], string[]>> = {};
  for (const [key, value] of Object.entries(data)) {
    // a misspelled key must not silently drop a restriction
    if (!(CONFIG_KEYS as readonly string[]).includes(key)) throw new ConfigError(`${name}: unknown key "${key}" (known: ${CONFIG_KEYS.join(", ")})`);
    if (!Array.isArray(value) || value.length > MAX_PATHS || !value.every((v) => typeof v === "string" && v.trim() !== "" && v.length <= MAX_PATH_CHARS)) {
      throw new ConfigError(`${name}: "${key}" must be a list of at most ${MAX_PATHS} non-empty paths`);
    }
    out[key as (typeof CONFIG_KEYS)[number]] = value.map((v) => v.trim());
  }
  return out;
}

/** `~/x` → home, relative → against the repository root, absolute as is. Refuses the filesystem root and home itself. */
function resolvePath(p: string, root: string, home: string, name: string): string {
  const full = p === "~" || p.startsWith("~/") ? join(home, p.slice(1)) : isAbsolute(p) ? resolve(p) : resolve(root, p);
  if (full === parse(full).root || full === resolve(home)) throw new ConfigError(`${name}: "${p}" is too broad (filesystem root or home folder)`);
  return full;
}

export function readScopeConfig(root: string, opts: ScopeOptions = {}): ScopeConfig {
  const home = opts.home ?? homedir();
  const session = new Set<string>();
  let human: Set<string> | null = null;
  for (const name of [CONFIG_FILE, LOCAL_CONFIG_FILE]) {
    const label = `${STORE_DIR}/${name}`;
    const c = readConfigFile(join(root, STORE_DIR, name), label);
    for (const p of c.session_paths ?? []) session.add(resolvePath(p, root, home, label));
    if (c.human_session_paths) {
      human ??= new Set();
      for (const p of c.human_session_paths) human.add(resolvePath(p, root, home, label));
    }
  }
  return { session_paths: [...session], human_session_paths: human ? [...human] : null };
}

// ── the scope ──

export function projectScope(root: string, opts: ScopeOptions = {}): ProjectScope {
  const common = gitCommonDir(root);
  let config: ScopeConfig = { session_paths: [], human_session_paths: null };
  let problem: string | undefined;
  try {
    config = readScopeConfig(root, opts);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    problem = error.message;
  }
  const configured = [...new Set([...config.session_paths, ...(config.human_session_paths ?? [])])];
  // a configured folder of another repository (or of none) is an intentional addition; one inside this repository is not
  const added = common ? configured.filter((p) => gitCommonDir(p) !== common) : configured;
  const roots = [...new Set([resolve(root), ...(common ? linkedWorktrees(common) : []), ...configured])];
  const human = config.human_session_paths;
  const commonOf = new Map<string, string | null>();
  const inRepository = (cwd: string): boolean => {
    if (!cwd) return false;
    if (!common) return within(cwd, root); // the root is not a git repository (an explicit root setting)
    // also for a folder that no longer exists: the nearest existing ancestor decides
    let c = commonOf.get(cwd);
    if (c === undefined) commonOf.set(cwd, (c = gitCommonDir(cwd)));
    return c === common;
  };
  return {
    root,
    roots,
    human,
    problem,
    contains(cwd: string): boolean {
      if (!cwd) return false;
      return added.some((r) => within(cwd, r)) || inRepository(cwd);
    },
    inRepository,
    isHuman(cwd: string): boolean {
      return human === null || human.some((h) => within(cwd, h));
    },
  };
}
