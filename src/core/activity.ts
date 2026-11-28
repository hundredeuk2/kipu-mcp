// Commits per day as a stand-in signal for gaps in the ledger: a day with commits but no ledger events, or
// commits that name no work item, hints that something went unrecorded. It is NOT a miss rate: one goal spans
// many commits, a commit can serve several goals, and dropped goals often have no commit at all.
//
// A commit is "linked" when its message carries a WORK_TRAILER (`<Name>-Work: <id>`) or `Decision: <id>` trailer (git's own
// trailer parsing: the block at the end of the message). Commits are chosen and counted by one date, the
// author date (closest to the day the work was done). git can only filter by committer date, so the whole
// history is read and filtered here. Any failure (no git, not a repository, timeout) is an answer, never an exception.

import { execFile } from "node:child_process";
import { WORK_TRAILER } from "../name.ts";

export interface CommitInfo {
  /** author date, ISO-8601 */
  at: string;
  linked: boolean;
}

/**
 * Why commits could not be read: fixed codes only. git's own message is never passed on, because it can hold
 * absolute paths and user names, and the graph is made to be shared.
 */
export const ACTIVITY_UNAVAILABLE = ["git_not_found", "not_a_repository", "unsafe_repository", "git_timeout", "git_failed"] as const;
export type ActivityUnavailable = (typeof ACTIVITY_UNAVAILABLE)[number];

export type CommitRead = { status: "ok"; commits: CommitInfo[] } | { status: "unavailable"; reason: ActivityUnavailable };

/** Sort a failed `git log` into a fixed code (the stderr text is only read here, never kept). */
export function classifyGitFailure(error: { code?: unknown; killed?: boolean }, stderr: string): ActivityUnavailable {
  if (error.code === "ENOENT") return "git_not_found";
  if (error.killed) return "git_timeout";
  if (/dubious ownership|unsafe repository/i.test(stderr)) return "unsafe_repository";
  if (/not a git repository/i.test(stderr)) return "not_a_repository";
  return "git_failed";
}

export interface CommitReadOptions {
  /** keep commits whose author date is at or after this */
  since: Date;
  /** git executable (tests point it elsewhere); default "git" on PATH */
  gitBin?: string;
  timeoutMs?: number;
}

const RECORD = "\x1e";
const FIELD = "\x1f";
const LINK_TRAILER = new RegExp(`^(${WORK_TRAILER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|decision)[ \\t]*:[ \\t]*\\S`, "im");

/** True when trailer lines (git log %(trailers:only)) include a work (WORK_TRAILER) or Decision trailer with a value. */
export function linkedByTrailers(trailers: string): boolean {
  return LINK_TRAILER.test(trailers);
}

/**
 * Variables that make git use another repository than the one `-C` names (from `git rev-parse --local-env-vars`,
 * without the config ones). They are dropped so activity is always the ledger repository's history, even when the
 * graph is made from inside a git hook or with a stray GIT_DIR.
 */
const REPO_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_IMPLICIT_WORK_TREE", "GIT_GRAFT_FILE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE", "GIT_PREFIX", "GIT_SHALLOW_FILE"];

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat" };
  for (const name of REPO_ENV) delete env[name];
  return env;
}

export interface WorkCommit {
  sha: string;
  /** committer date: when the commit was made here (a rebase or amend makes it again) */
  at: string;
  /** work ids from WORK_TRAILER trailers */
  works: string[];
}

/**
 * Commits on the current branch of `dir` made at or after `since` that name work items (the Stop hook: "what did
 * this session commit to?"). The current branch, not all branches: other agents commit on their own branches.
 * Committer date, because a commit made in this session gets it now even when its author date is older.
 * The whole branch is walked, with no count limit and no early stop: plain --since stops at the first older commit,
 * so one ancestor with an earlier date (a rebase that kept it, a skewed clock) would hide session commits behind it.
 * --since-as-filter (git 2.37+) filters without stopping; an older git that rejects it gets the plain walk, and
 * the exact cut is always made here.
 */
export async function readWorkCommits(dir: string, opts: CommitReadOptions): Promise<WorkCommit[] | null> {
  const sinceSec = new Date(Math.floor(opts.since.getTime() / 1000) * 1000).toISOString().replace(".000Z", "Z");
  const format = `--format=${RECORD}%H${FIELD}%cI${FIELD}%(trailers:key=${WORK_TRAILER},valueonly=true,separator=%x2C)`;
  const run = (extra: string[]) =>
    new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
      execFile(opts.gitBin ?? "git", ["-C", dir, "log", "HEAD", ...extra, format], { timeout: opts.timeoutMs ?? 5_000, maxBuffer: 64 * 1024 * 1024, env: gitEnv() }, (error, stdout, stderr) =>
        resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr) }),
      );
    });
  let result = await run([`--since-as-filter=${sinceSec}`]);
  if (!result.ok && /since-as-filter/.test(result.stderr)) result = await run([]);
  if (!result.ok) return null;
  const since = opts.since.getTime();
  const out: WorkCommit[] = [];
  for (const record of result.stdout.split(RECORD)) {
    const [sha, at, trailers] = record.split(FIELD);
    if (!sha || !at || trailers === undefined) continue;
    const ms = Date.parse(at.trim());
    if (Number.isNaN(ms) || ms < since) continue;
    const works = [...new Set(trailers.split(/[\s,]+/).filter(Boolean))];
    if (works.length) out.push({ sha: sha.trim(), at: at.trim(), works });
  }
  return out;
}

export function readCommits(root: string, opts: CommitReadOptions): Promise<CommitRead> {
  // no --since: git's date limits use the committer date (and --since even stops at the first older commit)
  const args = ["-C", root, "log", "--branches", "--remotes", `--format=${RECORD}%aI${FIELD}%(trailers:only=true,unfold=true)`];
  const since = opts.since.getTime();
  return new Promise((resolve) => {
    execFile(
      opts.gitBin ?? "git",
      args,
      { timeout: opts.timeoutMs ?? 10_000, maxBuffer: 64 * 1024 * 1024, env: gitEnv() },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ status: "unavailable", reason: classifyGitFailure(error as { code?: unknown; killed?: boolean }, String(stderr)) });
          return;
        }
        const commits: CommitInfo[] = [];
        for (const record of String(stdout).split(RECORD)) {
          if (!record.trim()) continue;
          const sep = record.indexOf(FIELD);
          if (sep < 0) continue;
          const at = record.slice(0, sep).trim();
          const ms = Date.parse(at);
          if (Number.isNaN(ms) || ms < since) continue;
          commits.push({ at, linked: linkedByTrailers(record.slice(sep + 1)) });
        }
        resolve({ status: "ok", commits });
      },
    );
  });
}
