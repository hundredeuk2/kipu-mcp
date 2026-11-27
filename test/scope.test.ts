// 195: worktrees of one repository are one project, extra session paths, and whose "user" messages
// count as the person's (human_session_paths). Real git worktrees in a temp folder; synthetic logs only.

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveRoot } from "../src/core/context.ts";
import { Ledger, LedgerError } from "../src/core/ledger.ts";
import { ClaudeCodeLogs } from "../src/core/logs/claude-code.ts";
import { SessionLogs } from "../src/core/logs/session-logs.ts";
import type { LogEnv } from "../src/core/logs/session-log.ts";
import { gitCommonDir, projectScope } from "../src/core/scope.ts";
import { SessionStartHook } from "../src/hook/hooks.ts";
import { ENV_ROOT, STORE_DIR } from "../src/name.ts";

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: GIT_ENV, stdio: "pipe" }).toString();

interface Repos {
  base: string;
  /** main worktree, where the ledger lives */
  root: string;
  wtA: string;
  wtB: string;
  /** another repository next to it whose name shares the prefix */
  sibling: string;
  home: string;
  /** the folder the person talks in (outside the repository) */
  po: string;
  logs: LogEnv;
}

async function makeRepos(): Promise<Repos> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-scope-")));
  const root = join(base, "repo");
  await mkdir(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "-q", "--allow-empty", "-m", "init");
  const wtA = join(base, "workspaces", "builder");
  const wtB = join(base, "workspaces", "verifier");
  git(root, "worktree", "add", "-q", "-b", "a", wtA);
  git(root, "worktree", "add", "-q", "-b", "b", wtB);
  const sibling = `${root}-private`;
  await mkdir(sibling);
  git(sibling, "init", "-q");
  const home = join(base, "home");
  const po = join(home, "coordinator");
  await mkdir(po, { recursive: true });
  return { base, root, wtA, wtB, sibling, home, po, logs: { claudeDir: join(base, "claude"), codexDir: join(base, "codex") } };
}

async function claudeSession(logs: LogEnv, cwd: string, session: string, uuid: string, text: string) {
  const dir = join(logs.claudeDir, "projects", ClaudeCodeLogs.projectDirName(cwd));
  await mkdir(dir, { recursive: true });
  const line = { type: "user", uuid, cwd, sessionId: session, timestamp: "2026-11-26T09:00:00.000Z", message: { role: "user", content: text } };
  await writeFile(join(dir, `${session}.jsonl`), `${JSON.stringify(line)}\n`);
}

async function codexSession(logs: LogEnv, cwd: string, id: string, text: string) {
  const day = join(logs.codexDir, "sessions", "2026", "11", "26");
  await mkdir(day, { recursive: true });
  const lines = [
    { timestamp: "2026-11-26T09:00:00.000Z", type: "session_meta", payload: { id, cwd } },
    { timestamp: "2026-11-26T09:00:01.000Z", type: "event_msg", payload: { type: "user_message", message: text } },
    { timestamp: "2026-11-26T09:00:02.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] } },
  ];
  await writeFile(join(day, `rollout-2026-11-26T09-00-00-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

async function setConfig(root: string, data: unknown, name = "config.json") {
  await mkdir(join(root, STORE_DIR), { recursive: true });
  await writeFile(join(root, STORE_DIR, name), typeof data === "string" ? data : JSON.stringify(data));
}

/** The usual multi-agent world: the person in ~/coordinator, a worker in a worktree reading a pasted brief. */
async function world() {
  const r = await makeRepos();
  await claudeSession(r.logs, r.po, "po-session", "po-1", "결제는 Toss로 가자");
  await claudeSession(r.logs, r.wtA, "worker-session", "w-1", "역할: Builder. 작업 195: 결제는 Toss로 간다");
  await claudeSession(r.logs, r.sibling, "sibling-session", "s-1", "SIBLING_PRIVATE 결제");
  const ledger = new Ledger(r.root, { logs: r.logs, home: r.home });
  await ledger.setWorkContext({ work_id: "pay", purpose: "결제 모듈 교체" }, "claude-code");
  return { ...r, ledger };
}

const decision = { work_id: "pay", choice: "Toss로 간다", reason: "수수료", decided_by: "user" };

async function refusal(p: Promise<unknown>): Promise<LedgerError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(LedgerError);
  expect((e as LedgerError).code).toBe("provenance_unverified");
  return e as LedgerError;
}

const checks = (e: LedgerError) => (e.details as { evidence: Array<{ check: string }> }).evidence.map((x) => x.check);

describe("worktrees of one repository are one project (195 scope 1)", () => {
  it("all worktrees share one git common dir; the sibling repository does not", async () => {
    const r = await makeRepos();
    const common = gitCommonDir(r.root);
    expect(common).toBe(join(r.root, ".git"));
    expect(gitCommonDir(join(r.wtA))).toBe(common);
    expect(gitCommonDir(r.wtB)).toBe(common);
    expect(gitCommonDir(r.sibling)).not.toBe(common);
    expect(gitCommonDir(r.home)).toBeNull();
  });

  it("the ledger lives in the main worktree by default, from any worktree or subfolder; KIPU_ROOT wins", async () => {
    const r = await makeRepos();
    await mkdir(join(r.wtA, "src", "deep"), { recursive: true });
    expect(resolveRoot(join(r.wtA, "src", "deep"), undefined, {})).toBe(r.root);
    expect(resolveRoot(r.wtB, undefined, {})).toBe(r.root);
    expect(resolveRoot(r.root, undefined, {})).toBe(r.root);
    expect(resolveRoot(r.wtA, undefined, { [ENV_ROOT]: r.wtB })).toBe(r.wtB);
    expect(resolveRoot(r.sibling, undefined, {})).toBe(r.sibling);
  });

  it("a bare repository has no main worktree: the worktree keeps its own ledger", async () => {
    const r = await makeRepos();
    const bare = join(r.base, "bare.git");
    git(r.base, "clone", "-q", "--bare", r.root, bare);
    const wt = join(r.base, "from-bare");
    git(bare, "worktree", "add", "-q", wt, "main");
    expect(resolveRoot(wt, undefined, {})).toBe(wt);
  });

  it("sessions in any worktree count as this project, for listing and lookup; the sibling repository still does not", async () => {
    const r = await makeRepos();
    await claudeSession(r.logs, r.wtA, "wa", "wa-1", "A에서 한 말");
    await claudeSession(r.logs, join(r.wtB, "pkg"), "wbb", "wb-1", "B 하위 폴더에서 한 말");
    await claudeSession(r.logs, r.sibling, "sib", "s-1", "SIBLING_PRIVATE");
    await codexSession(r.logs, r.wtB, "66666666-0000-4000-8000-000000000006", "codex in B");
    await codexSession(r.logs, r.sibling, "77777777-0000-4000-8000-000000000007", "SIBLING_PRIVATE codex");
    const claude = await SessionLogs.fromEnv(r.logs).list("claude-code", r.root);
    expect(claude.status === "ok" && claude.messages.map((m) => m.message).sort()).toEqual(["wa-1", "wb-1"]);
    const codex = await SessionLogs.fromEnv(r.logs).list("codex", r.root);
    expect(codex.status === "ok" && codex.messages.map((m) => m.text)).toEqual(["codex in B"]);
    expect(JSON.stringify([claude, codex])).not.toContain("SIBLING");
    expect(await SessionLogs.fromEnv(r.logs).find("claude-code", r.root, "wa", "wa-1")).toMatchObject({ status: "found", msg: { role: "user", cwd: r.wtA } });
    expect(await SessionLogs.fromEnv(r.logs).find("claude-code", r.root, "sib", "s-1")).toEqual({ status: "other_project" });
    expect(await SessionLogs.fromEnv(r.logs).find("codex", r.root, "77777777-0000-4000-8000-000000000007", "line:2")).toEqual({ status: "other_project" });
    // the same holds with the ledger opened from a worktree path
    expect(await SessionLogs.fromEnv(r.logs).find("claude-code", r.wtB, "wa", "wa-1")).toMatchObject({ status: "found" });
  });

  it("a worktree whose registration is stale still counts through its git common dir", async () => {
    const r = await makeRepos();
    const entry = join(r.root, ".git", "worktrees", "builder", "gitdir");
    await writeFile(entry, "/nowhere/.git\n");
    expect(projectScope(r.root).roots).not.toContain(r.wtA);
    await claudeSession(r.logs, r.wtA, "wa", "wa-1", "A에서 한 말");
    expect(await SessionLogs.fromEnv(r.logs).find("claude-code", r.root, "wa", "wa-1")).toMatchObject({ status: "found" });
  });

  it("the session-start hook in a worktree prints the main worktree's ledger", async () => {
    const r = await makeRepos();
    const ledger = new Ledger(r.root, { logs: r.logs });
    await ledger.setWorkContext({ work_id: "w1", purpose: "본체 원장의 작업" }, "cli");
    const out = await new SessionStartHook().run({ stdin: JSON.stringify({ cwd: r.wtA }), cwd: r.base, format: "text", env: {}, logs: r.logs });
    expect(out).toContain("본체 원장의 작업");
  });

  it("decided_by user accepts a message from a worktree session when nothing narrows it (default unchanged)", async () => {
    const { ledger } = await world();
    const r = await ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "worker-session", message: "w-1" }] }, "claude-code");
    expect(r.decision.provenance).toBe("user·log");
    const e = await refusal(ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "po-session", message: "po-1" }] }, "claude-code"));
    expect(checks(e)).toEqual(["other_project"]); // ~/coordinator is not configured yet
  });
});

describe("extra session paths (195 scope 2)", () => {
  it("a configured folder counts as this project: ~, relative and absolute forms; its prefix sibling does not", async () => {
    const { ledger, root, po, logs } = await world();
    await mkdir(`${po}-private`, { recursive: true });
    await claudeSession(logs, `${po}-private`, "po-private", "pp-1", "PO_PRIVATE");
    await setConfig(root, { session_paths: ["~/coordinator"] });
    expect(ledger.scope().roots).toContain(po);
    const r = await ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "po-session", message: "po-1" }] }, "claude-code");
    expect(r.decision.provenance).toBe("user·log");
    const e = await refusal(ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "po-private", message: "pp-1" }] }, "claude-code"));
    expect(checks(e)).toEqual(["other_project"]);
    const listed = await ledger.findEvidence({});
    expect(listed.messages.map((m) => m.message).sort()).toEqual(["po-1", "w-1"]);
    expect(JSON.stringify(listed)).not.toMatch(/PO_PRIVATE|SIBLING/);
    for (const form of ["../home/coordinator", po]) {
      await setConfig(root, { session_paths: [form] });
      expect(ledger.scope().roots).toContain(po);
    }
  });

  it("config.local.json adds to config.json, and is gitignored, also in stores made before 195", async () => {
    const { ledger, root, po } = await world();
    const gitignore = join(root, STORE_DIR, ".gitignore");
    expect(await readFile(gitignore, "utf8")).toContain("config.local.json");
    await writeFile(gitignore, "usage.jsonl\ntmp/\nlocks/\n"); // an older store
    await setConfig(root, { session_paths: [po] }, "config.local.json");
    expect((await ledger.doctor(false)).issues.join("\n")).toContain("config.local.json is not in");
    expect((await ledger.doctor(true)).fixed).toBe(1);
    expect(await readFile(gitignore, "utf8")).toMatch(/\nconfig\.local\.json\n$/);
    expect((await ledger.doctor(false)).issues).toEqual([]);
    await writeFile(gitignore, "usage.jsonl\n");
    await ledger.setWorkContext({ work_id: "pay", next_action: "다음" }, "cli"); // any write upgrades it
    expect(await readFile(gitignore, "utf8")).toContain("config.local.json");
    await setConfig(root, { session_paths: [join(root, "..", "other")] });
    expect(ledger.scope().roots).toEqual(expect.arrayContaining([po, join(root, "..", "other")]));
  });
});

describe("whose user messages count as the person's (195 scope 3)", () => {
  it("with human_session_paths set, a worker's pasted brief is refused as not_human_session; the person's message is accepted", async () => {
    const { ledger, root } = await world();
    await setConfig(root, { human_session_paths: ["~/coordinator"] });
    const byId = await refusal(ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "worker-session", message: "w-1" }] }, "claude-code"));
    expect(checks(byId)).toEqual(["not_human_session"]);
    const byQuote = await refusal(ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", quote: "역할: Builder" }] }, "claude-code"));
    expect(checks(byQuote)).toEqual(["not_human_session"]);
    const nowhere = await refusal(ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", quote: "없는 말" }] }, "claude-code"));
    expect(checks(nowhere)).toEqual(["not_found"]);
    // human paths count as this project without listing them twice
    const ok = await ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", quote: "Toss로 가자" }] }, "claude-code");
    expect(ok.decision.provenance).toBe("user·log");
    expect(ok.evidence).toEqual([{ client: "claude-code", check: "verified" }]);
    const file = await readFile(join(root, STORE_DIR, "decisions", `${ok.decision.id}.md`), "utf8");
    expect(file).toContain("session: po-session");
    expect(file).toContain("message: po-1");
  });

  it("find_evidence lists only the person's sessions and says so; evidence check tells which side a message is on", async () => {
    const { ledger, root } = await world();
    await setConfig(root, { human_session_paths: ["~/coordinator"] });
    const listed = await ledger.findEvidence({});
    expect(listed).toMatchObject({ human_sessions_only: true, messages: [{ session: "po-session", message: "po-1" }] });
    expect(listed.messages).toHaveLength(1);
    expect(await ledger.checkEvidence("claude-code", "worker-session", "w-1")).toMatchObject({ status: "found", role: "user", human_session: false });
    expect(await ledger.checkEvidence("claude-code", "po-session", "po-1")).toMatchObject({ status: "found", human_session: true });
    await rm(join(root, STORE_DIR, "config.json"));
    const unrestricted = await ledger.findEvidence({});
    expect("human_sessions_only" in unrestricted).toBe(false);
    expect("human_session" in (await ledger.checkEvidence("claude-code", "worker-session", "w-1"))).toBe(false);
  });

  it("applies to Codex sessions too", async () => {
    const { ledger, root, wtB, po, logs } = await world();
    await codexSession(logs, wtB, "88888888-0000-4000-8000-000000000008", "Codex 워커가 받은 지시서");
    await codexSession(logs, po, "99999999-0000-4000-8000-000000000009", "Codex로 오너가 한 말");
    await setConfig(root, { human_session_paths: [po] });
    const e = await refusal(ledger.recordDecision({ ...decision, evidence: [{ client: "codex", session: "88888888-0000-4000-8000-000000000008", message: "line:2" }] }, "codex"));
    expect(checks(e)).toEqual(["not_human_session"]);
    const ok = await ledger.recordDecision({ ...decision, evidence: [{ client: "codex", session: "99999999-0000-4000-8000-000000000009", message: "line:2" }] }, "codex");
    expect(ok.decision.provenance).toBe("user·log");
    const listed = await ledger.findEvidence({ client: "codex" });
    expect(listed.messages.map((m) => m.excerpt)).toEqual(["Codex로 오너가 한 말"]);
  });

  it("the label is worked out again on read: a worker-session citation reads as unverified once the setting exists", async () => {
    const { ledger, root } = await world();
    const r = await ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "worker-session", message: "w-1" }] }, "claude-code");
    const before = await ledger.resume({ work_id: "pay" });
    expect(before.found && before.decisions[0]?.provenance).toBe("user·log");
    await setConfig(root, { human_session_paths: ["~/coordinator"] });
    const after = await ledger.resume({ work_id: "pay" });
    expect(after.found && after.decisions[0]).toMatchObject({ id: r.decision.id, provenance: "user·unverified" });
    const hits = await ledger.search({ work_id: "pay" });
    expect(JSON.stringify(hits)).toContain("user·unverified");
  });

  it("a setting that cannot be read narrows instead of widening: nothing counts as the user's, and it is reported", async () => {
    const { ledger, root } = await world();
    const kept = await ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "worker-session", message: "w-1" }] }, "claude-code");
    for (const [bad, says] of [
      ["{ not json", "not valid JSON"],
      [{ human_paths: ["~/coordinator"] }, 'unknown key "human_paths"'],
      [{ session_paths: ["~"] }, "too broad"],
      [{ session_paths: ["/"] }, "too broad"],
      [{ human_session_paths: "~/coordinator" }, "must be a list"],
    ] as const) {
      await setConfig(root, bad);
      const e = await refusal(ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "po-session", message: "po-1" }] }, "claude-code"));
      expect(checks(e)[0]).toContain(says);
      const listed = await ledger.findEvidence({});
      expect(listed.messages).toEqual([]);
      expect(listed.unavailable?.["claude-code"]).toContain(says);
      expect(await ledger.checkEvidence("claude-code", "po-session", "po-1")).toMatchObject({ status: "unavailable" });
      const resumed = await ledger.resume({ work_id: "pay" });
      expect(resumed.found && resumed.decisions.find((d) => d.id === kept.decision.id)?.provenance).toBe("user·unconfirmed");
      expect((await ledger.doctor(false)).issues.join("\n")).toContain(says);
    }
  });
});

// ── 2nd round: 196 findings ──

describe("a separate repository below the root is another project (196 F196-01)", () => {
  async function nested() {
    const r = await makeRepos();
    const child = join(r.root, "child");
    await mkdir(child);
    git(child, "init", "-q");
    git(child, "commit", "-q", "--allow-empty", "-m", "child");
    const src = join(r.root, "src");
    await mkdir(src);
    await claudeSession(r.logs, child, "child-claude", "c-1", "CHILD_REPO 결제는 Toss");
    await codexSession(r.logs, child, "aaaaaaaa-0000-4000-8000-00000000000a", "CHILD_REPO codex 결제는 Toss");
    await claudeSession(r.logs, src, "src-claude", "src-1", "하위 폴더에서 결제는 Toss");
    const ledger = new Ledger(r.root, { logs: r.logs, home: r.home });
    await ledger.setWorkContext({ work_id: "pay", purpose: "결제" }, "cli");
    return { ...r, child, src, ledger };
  }

  it("listing, lookup by id and recording all refuse it; a plain subfolder still counts", async () => {
    const { ledger, logs, root } = await nested();
    const listed = await ledger.findEvidence({});
    expect(listed.messages.map((m) => m.message)).toEqual(["src-1"]);
    expect(JSON.stringify(listed)).not.toContain("CHILD_REPO");
    expect(await SessionLogs.fromEnv(logs).find("claude-code", root, "child-claude", "c-1")).toEqual({ status: "other_project" });
    expect(await SessionLogs.fromEnv(logs).find("codex", root, "aaaaaaaa-0000-4000-8000-00000000000a", "line:2")).toEqual({ status: "other_project" });
    for (const evidence of [
      { client: "claude-code", session: "child-claude", message: "c-1" },
      { client: "codex", session: "aaaaaaaa-0000-4000-8000-00000000000a", message: "line:2" },
    ]) {
      expect(checks(await refusal(ledger.recordDecision({ ...decision, evidence: [evidence] }, "cli")))).toEqual(["other_project"]);
    }
    expect((await ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "src-claude", message: "src-1" }] }, "cli")).decision.provenance).toBe("user·log");
    // a folder that is gone is judged by its nearest existing ancestor
    expect(projectScope(root).contains(join(root, "child", "gone"))).toBe(false);
    expect(projectScope(root).contains(join(root, "src", "gone"))).toBe(true);
  });

  it('"." in the settings does not admit it; naming it in session_paths does, and the read-time label follows the setting', async () => {
    const { ledger, root } = await nested();
    await setConfig(root, { human_session_paths: ["."] });
    expect(checks(await refusal(ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "child-claude", message: "c-1" }] }, "cli")))).toEqual(["other_project"]);
    await setConfig(root, { session_paths: ["child"] });
    const r = await ledger.recordDecision({ ...decision, evidence: [{ client: "claude-code", session: "child-claude", message: "c-1" }] }, "cli");
    expect(r.decision.provenance).toBe("user·log");
    expect((await ledger.findEvidence({})).messages.map((m) => m.message).sort()).toEqual(["c-1", "line:2", "src-1"]);
    await rm(join(root, STORE_DIR, "config.json"));
    const after = await ledger.resume({ work_id: "pay" });
    expect(after.found && after.decisions.find((d) => d.id === r.decision.id)?.provenance).toBe("user·unverified");
  });

  it("a submodule is another repository too", async () => {
    const r = await makeRepos();
    const lib = join(r.base, "lib");
    await mkdir(lib);
    git(lib, "init", "-q");
    git(lib, "commit", "-q", "--allow-empty", "-m", "lib");
    git(r.root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "vendor/lib");
    const sub = join(r.root, "vendor", "lib");
    expect(gitCommonDir(sub)).toBe(join(r.root, ".git", "modules", "vendor", "lib"));
    await claudeSession(r.logs, sub, "sub-claude", "sub-1", "SUBMODULE");
    expect(await SessionLogs.fromEnv(r.logs).find("claude-code", r.root, "sub-claude", "sub-1")).toEqual({ status: "other_project" });
    const listed = await SessionLogs.fromEnv(r.logs).list("claude-code", r.root);
    expect(listed).toEqual({ status: "ok", messages: [] });
  });
});

describe("path aliases do not hide sessions from the listing (196 F196-02)", () => {
  it("a worktree session logged under an alias path is listed, from either spelling of the root, like its lookup by id", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-alias-")));
    const realDir = join(base, "real");
    const link = join(base, "link"); // like macOS /tmp → /private/tmp
    await mkdir(realDir);
    await symlink(realDir, link);
    const root = join(link, "repo");
    await mkdir(root);
    git(root, "init", "-q", "-b", "main");
    git(root, "commit", "-q", "--allow-empty", "-m", "init");
    git(root, "worktree", "add", "-q", "-b", "a", join(link, "wt"));
    const logs: LogEnv = { claudeDir: join(base, "claude"), codexDir: join(base, "codex") };
    await claudeSession(logs, join(link, "wt"), "alias-wt", "aw-1", "별칭 경로의 worktree");
    await claudeSession(logs, join(realDir, "wt"), "real-wt", "rw-1", "실제 경로의 worktree");
    await claudeSession(logs, join(link, "repo-private"), "alias-sib", "as-1", "ALIAS_SIBLING");
    await codexSession(logs, join(link, "wt"), "bbbbbbbb-0000-4000-8000-00000000000b", "codex 별칭 worktree");
    for (const ledgerRoot of [root, join(realDir, "repo")]) {
      const claude = await SessionLogs.fromEnv(logs).list("claude-code", ledgerRoot);
      expect(claude.status === "ok" && claude.messages.map((m) => m.message).sort()).toEqual(["aw-1", "rw-1"]);
      for (const [session, message] of [["alias-wt", "aw-1"], ["real-wt", "rw-1"]] as const) {
        expect(await SessionLogs.fromEnv(logs).find("claude-code", ledgerRoot, session, message)).toMatchObject({ status: "found" });
      }
      expect(await SessionLogs.fromEnv(logs).find("claude-code", ledgerRoot, "alias-sib", "as-1")).toEqual({ status: "other_project" });
      const codex = await SessionLogs.fromEnv(logs).list("codex", ledgerRoot);
      expect(codex.status === "ok" && codex.messages.map((m) => m.text)).toEqual(["codex 별칭 worktree"]);
    }
  });

  it("configured paths match across aliases in both directions", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-alias-")));
    const realDir = join(base, "real");
    const link = join(base, "link");
    await mkdir(join(realDir, "po"), { recursive: true });
    await symlink(realDir, link);
    const root = join(base, "repo");
    await mkdir(root);
    git(root, "init", "-q");
    const logs: LogEnv = { claudeDir: join(base, "claude"), codexDir: join(base, "codex") };
    await claudeSession(logs, join(realDir, "po"), "po-real", "pr-1", "실제 경로에서 한 말");
    await claudeSession(logs, join(link, "po"), "po-alias", "pa-1", "별칭 경로에서 한 말");
    for (const configured of [join(link, "po"), join(realDir, "po")]) {
      await setConfig(root, { human_session_paths: [configured] });
      const ledger = new Ledger(root, { logs });
      const listed = await ledger.findEvidence({});
      expect(listed.messages.map((m) => m.message).sort()).toEqual(["pa-1", "pr-1"]);
      expect(await ledger.checkEvidence("claude-code", "po-alias", "pa-1")).toMatchObject({ status: "found", human_session: true });
    }
  });
});
