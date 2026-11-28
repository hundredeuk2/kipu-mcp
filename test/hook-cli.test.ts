import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { Ledger } from "../src/core/ledger.ts";
import { SessionStartHook } from "../src/hook/hooks.ts";
import { STORE_DIR } from "../src/name.ts";
import { CLAUDE_SESSION, makeWorld, PKG_DIR } from "./helpers.ts";

const exec = promisify(execFile);
const CLI = join(PKG_DIR, "src", "cli", "main.ts");

async function cli(cwd: string, env: Record<string, string>, args: string[], stdin?: string) {
  const pending = exec(process.execPath, [CLI, ...args], { cwd, env });
  // promisified execFile exposes the child process on the promise itself
  pending.child.stdin?.end(stdin ?? "");
  return pending.then(
    (r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
    (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }),
  );
}

async function snapshotStore(root: string) {
  const out: Record<string, string> = {};
  for (const sub of ["work", "decisions"]) {
    for (const name of await readdir(join(root, STORE_DIR, sub)).catch(() => [] as string[])) out[`${sub}/${name}`] = await readFile(join(root, STORE_DIR, sub, name), "utf8");
  }
  return out;
}

describe("session-start hook", () => {
  it("prints nothing without a ledger or without active work", async () => {
    const world = await makeWorld();
    expect(await new SessionStartHook().run({ stdin: JSON.stringify({ cwd: world.root }), cwd: "/", format: "json", logs: world.logs })).toBe("");
    const ledger = new Ledger(world.root, { logs: world.logs });
    await ledger.setWorkContext({ work_id: "w", purpose: "p", status: "done" }, "cli");
    expect(await new SessionStartHook().run({ stdin: JSON.stringify({ cwd: world.root }), cwd: "/", format: "json", logs: world.logs })).toBe("");
    expect(await new SessionStartHook().run({ stdin: "not json", cwd: world.base, format: "json", logs: world.logs })).toBe("");
  });

  it("prints the resume summary as hook JSON within the length limit, and changes no record", async () => {
    const world = await makeWorld();
    const ledger = new Ledger(world.root, { logs: world.logs });
    await ledger.setWorkContext({ work_id: "pay", purpose: "결제 모듈 교체", next_action: "Toss SDK 붙이기" }, "cli");
    for (let i = 0; i < 12; i++) await ledger.recordDecision({ work_id: "pay", choice: `결정 ${i} ${"설명".repeat(40)}`, reason: "이유 ".repeat(60), decided_by: "agent" }, "cli");
    const before = await snapshotStore(world.root);
    const out = await new SessionStartHook().run({ stdin: JSON.stringify({ cwd: join(world.root, "src"), session_id: "s" }), cwd: "/", format: "json", logs: world.logs });
    const parsed = JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
    const text = parsed.hookSpecificOutput.additionalContext;
    expect(text.length).toBeLessThanOrEqual(SessionStartHook.MAX_CHARS);
    expect(text).toContain("Work pay (active): 결제 모듈 교체");
    expect(text).toContain("Next: Toss SDK 붙이기");
    expect(text).toContain("… (more: resume_context)");
    expect(await snapshotStore(world.root)).toEqual(before);
  });
});

describe("CLI", () => {
  it("covers the tool commands, evidence picking, stats and the hook", async () => {
    const world = await makeWorld();
    const { root, env } = world;
    expect((await cli(root, env, ["work", "set", "--id", "pay", "--purpose", "결제 모듈 교체"])).stdout).toContain("created: pay");

    const pick = await cli(root, env, ["evidence", "pick", "--contains", "Toss"]);
    expect(pick.stdout).toContain(`claude-code --session ${CLAUDE_SESSION} --message u-1`);
    expect(pick.stdout).not.toContain("sk-ant-api03");

    const check = await cli(root, env, ["evidence", "check", "--client", "codex", "--session", "22222222-bbbb-4ccc-8ddd-000000000002", "--message", "line:6"]);
    expect(check.stdout).toContain("user");
    expect(check.stdout).not.toContain("hunter2");

    const refused = await cli(root, env, ["decide", "--work", "pay", "--choice", "Toss", "--reason", "r", "--by", "user"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("provenance_unverified");

    const ok = await cli(root, env, ["decide", "--work", "pay", "--choice", "Toss", "--reason", "수수료", "--by", "user", "--evidence-client", "claude-code", "--session", CLAUDE_SESSION, "--message", "u-1", "--alt", "Stripe", "--ref", "src/pay.ts"]);
    expect(ok.stdout).toMatch(/^recorded: d-\w+ \[user·log\] Toss/);
    const manual = await cli(root, env, ["decide", "--work", "pay", "--choice", "정산 주기 주 1회", "--reason", "r", "--by", "user", "--manual-quote", "주 1회로 하자"]);
    expect(manual.stdout).toContain("[user·manual]");

    const search = await cli(root, env, ["search", "--path", "src/pay.ts", "--json"]);
    expect(JSON.parse(search.stdout).items).toHaveLength(1);
    const resume = await cli(root, env, ["resume"]);
    expect(resume.stdout).toContain("Work pay (active)");

    const hook = await cli(world.base, env, ["hook", "session-start", "--format", "text"], JSON.stringify({ cwd: root }));
    expect(hook.stdout).toContain("Work pay (active)");

    // after a compaction, counted apart; opening one record, counted apart from search
    await cli(world.base, env, ["hook", "session-start", "--format", "text"], JSON.stringify({ cwd: root, source: "compact" }));
    const id = (JSON.parse((await cli(root, env, ["search", "--path", "src/pay.ts", "--json"])).stdout).items[0] as { id: string }).id;
    await cli(root, env, ["show", id]);

    const stats = await cli(root, env, ["stats", "--json"]);
    const s = JSON.parse(stats.stdout);
    expect(s.records).toMatchObject({ work: 1, decisions: 2, decided_by_user: 2, by_provenance: { "user·log": 1, "user·manual": 1 }, work_by_status: { active: 1 } });
    expect(s.usage.by_tool.record_decision).toMatchObject({ calls: 3, failed: 1 });
    expect(s.usage.by_tool.hook_session_start.calls).toBe(1);
    expect(s.usage.by_tool.hook_session_compact.calls).toBe(1);
    expect(s.usage.by_tool.show_record.calls).toBe(1);
    expect((await cli(root, env, ["stats"])).stdout).toMatch(/decisions by provenance \{"user·log":1,"user·manual":1\}/);

    expect((await cli(world.base, env, ["search"])).code).toBe(2); // not a repository
    expect((await cli(root, env, ["frobnicate"])).code).toBe(2);
  });
});
