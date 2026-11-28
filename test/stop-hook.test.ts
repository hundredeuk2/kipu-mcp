import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readWorkCommits } from "../src/core/activity.ts";
import { FreshnessPolicy } from "../src/core/freshness.ts";
import { Ledger } from "../src/core/ledger.ts";
import { markSessionStart, readSessionState } from "../src/hook/state.ts";
import { SessionStartHook, StopHook } from "../src/hook/hooks.ts";
import { STORE_DIR } from "../src/name.ts";
import { PKG_DIR } from "./helpers.ts";

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const SESSION_START = "2026-11-27T10:00:00.000Z";

/** A repository and ledger: records written before (09:00) or during (10:30) a session that started at 10:00. */
async function world() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-stop-")));
  const root = join(base, "repo");
  await mkdir(root);
  const git = (env: Record<string, string>, ...args: string[]) => execFileSync("git", args, { cwd: root, env: { ...GIT_ENV, ...env }, stdio: "pipe" });
  git({}, "init", "-q", "-b", "main");
  const commit = (date: string, message: string) => git({ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, "commit", "-q", "--allow-empty", "-m", message);
  const logs = { claudeDir: join(base, "none"), codexDir: join(base, "none") };
  const at = (iso: string) => {
    let t = Date.parse(iso);
    return new Ledger(root, { logs, now: () => new Date((t += 1000)) });
  };
  const state = join(base, "state");
  await markSessionStart(state, "s1", new Date(SESSION_START));
  const run = (stdin: Record<string, unknown>, hook = new StopHook()) => hook.run({ stdin: JSON.stringify({ cwd: root, session_id: "s1", ...stdin }), cwd: "/", logs, stateDir: state });
  return { base, root, commit, at, run };
}

async function store(root: string) {
  const out: Record<string, string> = {};
  for (const sub of ["work", "decisions"]) for (const name of await readdir(join(root, STORE_DIR, sub)).catch(() => [] as string[])) out[`${sub}/${name}`] = await readFile(join(root, STORE_DIR, sub, name), "utf8");
  return out;
}

describe("Stop hook: commits in this session whose work the ledger does not reflect", () => {
  it("sends the agent back once per commit, names only what is missing, and changes no record", async () => {
    const w = await world();
    await w.at("2026-11-27T09:00:00Z").setWorkContext({ work_id: "a", purpose: "기록 안 고친 작업" }, "cli");
    await w.at("2026-11-27T09:00:00Z").setWorkContext({ work_id: "b", purpose: "세션 중 고친 작업" }, "cli");
    await w.at("2026-11-27T10:30:00Z").setWorkContext({ work_id: "b", next_action: "검증", reason: "진행" }, "cli");
    w.commit("2026-11-27T09:30:00Z", "before the session\n\nKipu-Work: a");
    w.commit("2026-11-27T10:10:00Z", "feat: a\n\nKipu-Work: a");
    w.commit("2026-11-27T10:20:00Z", "feat: b\n\nKipu-Work: b");
    w.commit("2026-11-27T10:25:00Z", "feat: unknown\n\nKipu-Work: zz");
    w.commit("2026-11-27T10:26:00Z", "chore: no trailer");
    const before = await store(w.root);

    const out = JSON.parse(await w.run({})) as { decision: string; reason: string };
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("- a: 1 commit, record not updated this session");
    expect(out.reason).toContain("- zz: 1 commit, no such work");
    expect(out.reason).not.toContain("- b:");
    expect(out.reason).toContain('reply "kipu: no change" and stop');
    expect(out.reason.split("\n")).toHaveLength(4); // header, two works, the way out

    expect(await w.run({})).toBe(""); // the same commits are not brought up again
    w.commit("2026-11-27T10:40:00Z", "fix: a again\n\nKipu-Work: a");
    expect(await w.run({ stop_hook_active: true })).toBe(""); // already sent back in this stop
    expect(JSON.parse(await w.run({})).reason).toContain("- a: 1 commit,"); // only the new one
    expect(await store(w.root)).toEqual(before);
  });

  it("a work written in the session but closed with its old next action is still named", async () => {
    const w = await world();
    await w.at("2026-11-27T09:00:00Z").setWorkContext({ work_id: "c", purpose: "닫힌 작업", next_action: "결함 수정 → 재검증" }, "cli");
    await w.at("2026-11-27T10:30:00Z").setWorkContext({ work_id: "c", status: "done", reason: "통과" }, "cli");
    w.commit("2026-11-27T10:31:00Z", "docs: accept c\n\nKipu-Work: c");
    expect(JSON.parse(await w.run({})).reason).toContain("- c: closed with its old next action");
  });

  it("decides staleness with the freshness policy it was given", async () => {
    const w = await world();
    await w.at("2026-11-27T09:00:00Z").setWorkContext({ work_id: "c", purpose: "닫힌 작업", next_action: "결함 수정 → 재검증" }, "cli");
    await w.at("2026-11-27T10:30:00Z").setWorkContext({ work_id: "c", status: "done", reason: "통과" }, "cli");
    w.commit("2026-11-27T10:31:00Z", "docs: accept c\n\nKipu-Work: c");
    expect(await w.run({}, new StopHook(new FreshnessPolicy([])))).toBe(""); // no rules: nothing is stale
  });

  it("a long session: an early commit behind 200 later ones without a trailer is still checked (F204-01)", async () => {
    const w = await world();
    await w.at("2026-11-27T09:00:00Z").setWorkContext({ work_id: "old", purpose: "세션 앞쪽에 커밋한 작업" }, "cli");
    w.commit("2026-11-27T09:30:00Z", "before the session\n\nKipu-Work: old");
    w.commit("2026-11-27T10:30:00Z", "feat: old\n\nKipu-Work: old");
    for (let i = 0; i < 200; i++) w.commit(new Date(Date.parse("2026-11-27T10:31:00Z") + i * 1000).toISOString(), `chore: ${i}`);
    const out = JSON.parse(await w.run({})) as { reason: string };
    expect(out.reason).toContain("- old: 1 commit, record not updated this session"); // the 09:30 one is before the start
  });

  it("an ancestor with an earlier date does not hide the session commits behind it, on new and old git (F204-03)", async () => {
    const w = await world();
    w.commit("2026-11-27T10:10:00Z", "A\n\nKipu-Work: a"); // parent order A → B → C → E
    w.commit("2026-11-27T09:00:00Z", "B\n\nKipu-Work: b");
    w.commit("2026-11-27T10:20:00Z", "C\n\nKipu-Work: c");
    w.commit("2026-11-27T09:30:00Z", "E\n\nKipu-Work: e");
    const since = new Date(SESSION_START);
    const works = async (gitBin?: string) => (await readWorkCommits(w.root, { since, ...(gitBin ? { gitBin } : {}) }))?.map((c) => c.works.join()).sort();
    expect(await works()).toEqual(["a", "c"]);
    // a git older than 2.37 rejects --since-as-filter: the whole branch is walked and cut here instead
    const oldGit = join(w.base, "old-git");
    await writeFile(oldGit, `#!/bin/sh\nfor a in "$@"; do case "$a" in --since-as-filter*) echo "fatal: unrecognized argument: $a" >&2; exit 128;; esac; done\nexec git "$@"\n`);
    await chmod(oldGit, 0o755);
    expect(await works(oldGit)).toEqual(["a", "c"]);
  });

  it("stays quiet without a session, a start mark, a repository or matching commits", async () => {
    const w = await world();
    await w.at("2026-11-27T09:00:00Z").setWorkContext({ work_id: "a", purpose: "p" }, "cli");
    expect(await w.run({})).toBe(""); // no commits at all
    w.commit("2026-11-27T10:10:00Z", "feat\n\nKipu-Work: a");
    expect(await w.run({ session_id: "../escape" })).toBe("");
    expect(await w.run({ session_id: "never-started" })).toBe(""); // no start mark: the transcript is not guessed at
    expect(await new StopHook().run({ stdin: "not json", cwd: w.root })).toBe("");
    expect(JSON.parse(await w.run({})).reason).toContain("- a: 1 commit");
  });

  it("from the CLI: session-start marks the start in CLAUDE_PLUGIN_DATA, keeps the first one, and stop reads it", async () => {
    const w = await world();
    await w.at("2026-11-27T09:00:00Z").setWorkContext({ work_id: "a", purpose: "p" }, "cli");
    const env = { ...process.env, HOME: w.base, CLAUDE_PLUGIN_DATA: join(w.base, "plugin-data") };
    const hook = (name: string, payload: object) =>
      execFileSync(process.execPath, [join(PKG_DIR, "src", "cli", "main.ts"), "hook", name], { cwd: w.root, env, input: JSON.stringify({ cwd: w.root, session_id: "cli-1", ...payload }) }).toString();
    hook("session-start", { source: "startup" });
    const file = join(w.base, "plugin-data", "sessions", "cli-1.json");
    const first = JSON.parse(await readFile(file, "utf8")) as { started_at: string };
    w.commit(new Date(Date.now() - 3_600_000).toISOString(), "older than the session\n\nKipu-Work: a");
    w.commit(new Date(Date.now() + 1000).toISOString(), "feat\n\nKipu-Work: a");
    hook("session-start", { source: "compact" });
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ started_at: first.started_at });
    expect(JSON.parse(hook("stop", {})).reason).toContain("- a: 1 commit,");
    expect(hook("stop", {})).toBe("");
  });
});

describe("Session-start hook and the Stop check", () => {
  it("notes the session's start even before the repository has a record, so its first commits count", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-first-")));
    const root = join(base, "repo");
    await mkdir(root);
    execFileSync("git", ["init", "-q"], { cwd: root, env: GIT_ENV });
    const state = join(base, "state");
    const out = await new SessionStartHook().run({ stdin: JSON.stringify({ cwd: root, session_id: "first" }), cwd: "/", logs: { claudeDir: join(base, "none"), codexDir: join(base, "none") }, stateDir: state });
    expect(out).toBe(""); // nothing to summarize yet
    expect(await readSessionState(state, "first")).toBeTruthy();
  });
});

