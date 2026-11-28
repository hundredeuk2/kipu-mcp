import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "../src/core/frontmatter.ts";
import { Ledger, LedgerError, READ_LIMITS } from "../src/core/ledger.ts";
import { ClaudeCodeLogs } from "../src/core/logs/claude-code.ts";
import { STORE_DIR } from "../src/name.ts";
import { CLAUDE_SESSION, CODEX_SESSION, makeWorld } from "./helpers.ts";

async function setup() {
  const world = await makeWorld();
  let t = Date.parse("2026-11-26T09:00:00.000Z");
  const ledger = new Ledger(world.root, { logs: world.logs, now: () => new Date((t += 1000)) });
  await ledger.setWorkContext({ work_id: "pay", purpose: "결제 모듈 교체", next_action: "Toss SDK 붙이기" }, "claude-code");
  return { ...world, ledger };
}

async function refused(p: Promise<unknown>, code: string) {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LedgerError);
  expect((error as LedgerError).code).toBe(code);
  return error as LedgerError;
}

const agentDecision = { work_id: "pay", choice: "Toss로 간다", reason: "수수료가 낮다", decided_by: "agent" };

describe("work context", () => {
  it("creates, keeps history and needs a reason to change status", async () => {
    const { ledger, root } = await setup();
    await refused(ledger.setWorkContext({ work_id: "pay", status: "paused" }, "codex"), "reason_required");
    const r = await ledger.setWorkContext({ work_id: "pay", status: "paused", reason: "SDK 계약 대기", next_action: "계약 뒤 재개" }, "codex");
    expect(r).toMatchObject({ status: "updated", changed: ["status", "next_action"] });
    expect((await ledger.setWorkContext({ work_id: "pay", next_action: "계약 뒤 재개" }, "codex")).status).toBe("unchanged");
    const { fm } = parseDocument(await readFile(join(root, STORE_DIR, "work", "pay.md"), "utf8"));
    expect(fm.history).toEqual([
      expect.objectContaining({ field: "created", to: "active", client: "claude-code" }),
      expect.objectContaining({ field: "status", from: "active", to: "paused", reason: "SDK 계약 대기", client: "codex" }),
      expect.objectContaining({ field: "next_action", from: "Toss SDK 붙이기", to: "계약 뒤 재개" }),
    ]);
  });

  it("generates ids, and a retried create with the same key does not duplicate", async () => {
    const { ledger } = await setup();
    await refused(ledger.setWorkContext({ next_action: "x" }, "cli"), "invalid_input");
    await refused(ledger.setWorkContext({ work_id: "../evil", purpose: "x" }, "cli"), "invalid_input");
    const a = await ledger.setWorkContext({ purpose: "캐시 교체", request_key: "k1" }, "cli");
    const b = await ledger.setWorkContext({ purpose: "캐시 교체", request_key: "k1" }, "cli");
    expect(a.status).toBe("created");
    expect(b).toMatchObject({ status: "exists", work: { id: a.work.id } });
    expect(a.work.id).toMatch(/^w-[0-9a-z]{8}$/);
  });

  it("keeps a person's own notes and extra keys when updating", async () => {
    const { ledger, root } = await setup();
    const file = join(root, STORE_DIR, "work", "pay.md");
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace("---\n", "---\nowner: me\n") + "\n사람이 적은 메모\n");
    await ledger.setWorkContext({ work_id: "pay", next_action: "새 행동" }, "cli");
    const after = await readFile(file, "utf8");
    expect(after).toContain("owner: me");
    expect(after).toContain("사람이 적은 메모");
    expect(after).toContain("next_action: 새 행동");
  });
});

describe("decisions and supersede", () => {
  it("records with alternatives, refs and a retry key", async () => {
    const { ledger, root } = await setup();
    await refused(ledger.recordDecision({ ...agentDecision, work_id: "nope" }, "cli"), "unknown_work");
    const r1 = await ledger.recordDecision({ ...agentDecision, alternatives: ["Stripe"], refs: ["src/pay.ts"], request_key: "r-1" }, "codex");
    const r2 = await ledger.recordDecision({ ...agentDecision, request_key: "r-1" }, "codex");
    expect(r1.status).toBe("recorded");
    expect(r2).toMatchObject({ status: "exists", decision: { id: r1.decision.id } });
    expect(await readdir(join(root, STORE_DIR, "decisions"))).toHaveLength(1);
    const text = await readFile(join(root, STORE_DIR, "decisions", `${r1.decision.id}.md`), "utf8");
    expect(text).toContain("decided_by: agent");
    expect(text).toContain("client: codex");
    expect(text).not.toContain("r-1"); // only a hash of the key is stored
  });

  it("supersedes: old stays searchable as superseded, a second supersede of the old one is refused", async () => {
    const { ledger } = await setup();
    const old = await ledger.recordDecision(agentDecision, "cli");
    const s = await ledger.supersedeDecision({ old_id: old.decision.id, choice: "Stripe로 되돌린다", reason: "해외 결제", change_reason: "해외 사용자 요구", decided_by: "agent" }, "cli");
    expect(s).toMatchObject({ status: "superseded", old_id: old.decision.id, decision: { supersedes: old.decision.id } });
    const again = await refused(ledger.supersedeDecision({ old_id: old.decision.id, choice: "c", reason: "r", change_reason: "w", decided_by: "agent" }, "cli"), "already_superseded");
    expect(again.details).toEqual({ superseded_by: s.decision.id });

    const current = await ledger.search({ work_id: "pay", kind: "decision" });
    expect(current.items.map((i) => i.id)).toEqual([s.decision.id]);
    const all = await ledger.search({ work_id: "pay", kind: "decision", include_history: true });
    expect(all.items).toContainEqual(expect.objectContaining({ id: old.decision.id, status: "superseded", superseded_by: s.decision.id }));
  });

  it("recovers a supersede that stopped after the commit point", async () => {
    const { ledger, root } = await setup();
    const old = await ledger.recordDecision(agentDecision, "cli");
    const oldFile = join(root, STORE_DIR, "decisions", `${old.decision.id}.md`);
    const before = await readFile(oldFile, "utf8");
    const s = await ledger.supersedeDecision({ old_id: old.decision.id, choice: "Stripe", reason: "r", change_reason: "w", decided_by: "agent", request_key: "sup-1" }, "cli");
    // simulate a crash between the two writes: put the old file back as it was
    await writeFile(oldFile, before);
    const view = await ledger.search({ kind: "decision", include_history: true });
    expect(view.items).toContainEqual(expect.objectContaining({ id: old.decision.id, status: "superseded", superseded_by: s.decision.id }));
    expect((await ledger.resume({})).found && (await ledger.resume({ work_id: "pay" }))).toMatchObject({ decisions: [{ id: s.decision.id }] });
    expect((await ledger.doctor(false)).issues).toEqual([`decisions/${old.decision.id}.md: not yet marked superseded by ${s.decision.id}`]);
    // the retried call (same key) finishes the second half
    const retry = await ledger.supersedeDecision({ old_id: old.decision.id, choice: "Stripe", reason: "r", change_reason: "w", decided_by: "agent", request_key: "sup-1" }, "cli");
    expect(retry.status).toBe("exists");
    expect(await readFile(oldFile, "utf8")).toContain(`superseded_by: ${s.decision.id}`);
    expect((await ledger.doctor(false)).issues).toEqual([]);
  });

  it("doctor --fix finishes a half supersede", async () => {
    const { ledger, root } = await setup();
    const old = await ledger.recordDecision(agentDecision, "cli");
    const oldFile = join(root, STORE_DIR, "decisions", `${old.decision.id}.md`);
    const before = await readFile(oldFile, "utf8");
    await ledger.supersedeDecision({ old_id: old.decision.id, choice: "Stripe", reason: "r", change_reason: "w", decided_by: "agent" }, "cli");
    await writeFile(oldFile, before);
    expect((await ledger.doctor(true)).fixed).toBe(1);
    expect((await ledger.doctor(false)).issues).toEqual([]);
  });
});

describe("provenance rule", () => {
  it("refuses decided_by user without evidence", async () => {
    const { ledger } = await setup();
    await refused(ledger.recordDecision({ ...agentDecision, decided_by: "user" }, "claude-code"), "provenance_unverified");
  });

  it("accepts a Claude Code user message by ids, with a masked short quote", async () => {
    const { ledger, root } = await setup();
    const r = await ledger.recordDecision({ ...agentDecision, decided_by: "user", evidence: [{ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" }] }, "claude-code");
    expect(r.decision.provenance).toBe("user·log");
    const text = await readFile(join(root, STORE_DIR, "decisions", `${r.decision.id}.md`), "utf8");
    expect(text).toContain("결제 모듈은 Stripe 말고 Toss로 가자");
    expect(text).not.toContain("sk-ant-api03");
    expect(text).toContain("[REDACTED]");
  });

  it("accepts a Codex user message found by quote", async () => {
    const { ledger } = await setup();
    const r = await ledger.recordDecision({ ...agentDecision, decided_by: "user", evidence: [{ client: "codex", quote: "메모리 LRU로 하자" }] }, "codex");
    expect(r.decision.provenance).toBe("user·log");
    const search = await ledger.search({ query: "Toss" });
    expect(search.items[0]).toMatchObject({ provenance: "user·log" });
  });

  it.each([
    ["the assistant's message", { client: "claude-code", session: CLAUDE_SESSION, message: "a-1" }, "not_user (assistant)"],
    ["a tool result", { client: "claude-code", session: CLAUDE_SESSION, message: "t-1" }, "not_user (other)"],
    ["a background task notification", { client: "claude-code", session: CLAUDE_SESSION, message: "g-task", quote: "Use Redis for the cache" }, "not_user (other)"],
    ["the compaction summary", { client: "claude-code", session: CLAUDE_SESSION, message: "c-sum" }, "not_user (other)"],
    ["a quote that is not in the message", { client: "claude-code", session: CLAUDE_SESSION, message: "u-1", quote: "Stripe로 가자" }, "quote_mismatch"],
    ["an unknown message", { client: "codex", session: CODEX_SESSION, message: "line:99" }, "not_found"],
    ["a quote nobody said", { client: "codex", quote: "아무도 안 한 말" }, "not_found"],
    ["manual evidence outside the CLI", { client: "manual", quote: "내가 정했다" }, "manual_needs_cli"],
  ])("refuses %s", async (_name, evidence, check) => {
    const { ledger } = await setup();
    const e = await refused(ledger.recordDecision({ ...agentDecision, decided_by: "user", evidence: [evidence] }, "claude-code"), "provenance_unverified");
    expect(e.details).toMatchObject({ evidence: [expect.objectContaining({ check })] });
  });

  it("refuses when logs cannot be read, and says so", async () => {
    const world = await makeWorld({ logs: false });
    const ledger = new Ledger(world.root, { logs: world.logs });
    await ledger.setWorkContext({ work_id: "pay", purpose: "p" }, "cli");
    const e = await refused(ledger.recordDecision({ ...agentDecision, decided_by: "user", evidence: [{ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" }] }, "cli"), "provenance_unverified");
    expect(JSON.stringify(e.details)).toContain("unavailable");
  });

  it("accepts manual evidence from the CLI, and shows hand-edited user claims as unverified", async () => {
    const { ledger, root } = await setup();
    const r = await ledger.recordDecision({ ...agentDecision, decided_by: "user", evidence: [{ client: "manual", quote: "Toss로 가자고 내가 말했다" }] }, "cli", { manualAllowed: true });
    expect(r.decision.provenance).toBe("user·manual");
    const agent = await ledger.recordDecision({ ...agentDecision, choice: "에이전트 결정" }, "cli");
    const file = join(root, STORE_DIR, "decisions", `${agent.decision.id}.md`);
    await writeFile(file, (await readFile(file, "utf8")).replace("decided_by: agent", "decided_by: user"));
    const found = await ledger.search({ query: "에이전트" });
    expect(found.items[0]).toMatchObject({ decided_by: "user", provenance: "user·unverified" });
  });
});

describe("reading", () => {
  it("skips malformed files with a warning and still answers", async () => {
    const { ledger, root } = await setup();
    await ledger.recordDecision(agentDecision, "cli");
    const dir = join(root, STORE_DIR, "decisions");
    await writeFile(join(dir, "d-broken.md"), "---\nid: d-broken\nchoice: {oops}\n---\n");
    await writeFile(join(dir, "d-missing.md"), "---\nid: d-missing\nwork: pay\nstatus: current\nchoice: x\ncreated_at: now\n---\n");
    await writeFile(join(dir, "Not An Id.md"), "x");
    await writeFile(join(dir, "notes.txt"), "ignored");
    const r = await ledger.search({});
    expect(r.items.map((i) => i.kind).sort()).toEqual(["decision", "work"]);
    expect(r.skipped_files).toBe(3);
    expect(r.warnings?.join("\n")).toMatch(/d-broken\.md/);
    expect((await ledger.doctor(false)).issues.join("\n")).toMatch(/missing decided_by/);
  });

  it("re-reads records a person edited", async () => {
    const { ledger, root } = await setup();
    const r = await ledger.recordDecision(agentDecision, "cli");
    const file = join(root, STORE_DIR, "decisions", `${r.decision.id}.md`);
    await writeFile(file, (await readFile(file, "utf8")).replace("choice: Toss로 간다", "choice: Toss로 간다 (사람이 고침)").replace("수수료가 낮다", "수수료가 낮고 정산이 빠르다"));
    const resume = await ledger.resume({ work_id: "pay" });
    expect(resume.found && resume.decisions[0]).toMatchObject({ choice: "Toss로 간다 (사람이 고침)", reason: "수수료가 낮고 정산이 빠르다" });
  });

  it("search filters by words, path, work and history", async () => {
    const { ledger } = await setup();
    await ledger.setWorkContext({ work_id: "cache", purpose: "캐시 교체" }, "cli");
    await ledger.recordDecision({ ...agentDecision, refs: ["src/pay/toss.ts"] }, "cli");
    await ledger.recordDecision({ ...agentDecision, work_id: "cache", choice: "LRU 메모리 캐시", reason: "운영 단순", refs: ["src/cache/"] }, "cli");
    expect((await ledger.search({ query: "lru 캐시" })).items.map((i) => i.id)).toHaveLength(1);
    expect((await ledger.search({ path: "src/cache/lru.ts" })).items).toMatchObject([{ kind: "decision", work: "cache" }]);
    expect((await ledger.search({ path: "src/pay" })).items).toMatchObject([{ kind: "decision", work: "pay" }]);
    expect((await ledger.search({ work_id: "cache" })).items.map((i) => i.kind).sort()).toEqual(["decision", "work"]);
    await ledger.setWorkContext({ work_id: "cache", status: "done", reason: "배포함" }, "cli");
    expect((await ledger.search({ kind: "work" })).items.map((i) => i.id)).toEqual(["pay"]);
    expect((await ledger.search({ kind: "work", include_history: true })).items.map((i) => i.id).sort()).toEqual(["cache", "pay"]);
    expect((await ledger.search({ limit: 1 })).items).toHaveLength(1);
  });

  it("resume says nothing is recorded instead of guessing, and picks the most recent active work", async () => {
    const world = await makeWorld();
    const empty = new Ledger(world.root, { logs: world.logs });
    expect(await empty.resume({})).toEqual({ found: false, message: "No active work item is recorded." });
    const { ledger } = await setup();
    expect(await ledger.resume({ work_id: "zzz" })).toEqual({ found: false, message: 'No work item "zzz" is recorded.' });
    await ledger.setWorkContext({ work_id: "later", purpose: "나중 작업" }, "cli");
    await ledger.setWorkContext({ work_id: "later", status: "paused", reason: "보류" }, "cli");
    const r = await ledger.resume({});
    expect(r).toMatchObject({ found: true, work: { id: "pay" }, other_open: [] });
  });
});

// ── 194 follow-up ──

describe("provenance is re-checked on read", () => {
  async function userDecision() {
    const world = await setup();
    const r = await world.ledger.recordDecision({ ...agentDecision, decided_by: "user", evidence: [{ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" }] }, "claude-code");
    const file = join(world.root, STORE_DIR, "decisions", `${r.decision.id}.md`);
    const label = async () => ((await world.ledger.resume({ work_id: "pay" })) as { decisions: Array<{ provenance: string }> }).decisions[0]!.provenance;
    const sessionFile = join(world.logs.claudeDir, "projects", (await readdir(join(world.logs.claudeDir, "projects")))[0]!, `${CLAUDE_SESSION}.jsonl`);
    return { ...world, id: r.decision.id, file, label, sessionFile };
  }

  it("an intact record whose log still agrees reads as user·log", async () => {
    const { label, ledger } = await userDecision();
    expect(await label()).toBe("user·log");
    expect((await ledger.search({ query: "Toss" })).items[0]).toMatchObject({ provenance: "user·log" });
  });

  it("an agent record edited by hand into a 'verified' user claim reads as user·unverified", async () => {
    const { ledger, root } = await setup();
    const r = await ledger.recordDecision(agentDecision, "cli");
    const file = join(root, STORE_DIR, "decisions", `${r.decision.id}.md`);
    const text = (await readFile(file, "utf8"))
      .replace("decided_by: agent", "decided_by: user")
      .replace("evidence: []", `evidence:\n  - client: claude-code\n    role: assistant\n    quote: x\n    verified: "true"`);
    await writeFile(file, text);
    expect((await ledger.search({ query: "Toss" })).items[0]).toMatchObject({ decided_by: "user", provenance: "user·unverified" });
  });

  it("editing the choice of a verified decision breaks the seal", async () => {
    const { file, label, ledger } = await userDecision();
    await writeFile(file, (await readFile(file, "utf8")).replace("choice: Toss로 간다", "choice: Stripe로 간다"));
    expect(await label()).toBe("user·unverified");
    expect((await ledger.doctor(false)).issues.join("\n")).toMatch(/seal does not match/);
  });

  it("editing only the reason keeps the claim (reasons stay freely editable)", async () => {
    const { file, label } = await userDecision();
    await writeFile(file, (await readFile(file, "utf8")).replace("수수료가 낮다", "수수료가 낮고 정산이 빠르다"));
    expect(await label()).toBe("user·log");
  });

  it("forged evidence ids pointing at another real user message do not pass", async () => {
    const { file, label } = await userDecision();
    await writeFile(file, (await readFile(file, "utf8")).replace("message: u-1", "message: u-2"));
    expect(await label()).toBe("user·unverified"); // seal broken
  });

  it("a pruned session reads as user·unconfirmed; a changed message as user·unverified", async () => {
    const a = await userDecision();
    const original = await readFile(a.sessionFile, "utf8");
    await writeFile(a.sessionFile, original.replace("결제 모듈은 Stripe 말고 Toss로 가자", "결제 모듈은 Stripe로 가자"));
    expect(await a.label()).toBe("user·unverified");
    await rm(a.sessionFile);
    expect(await a.label()).toBe("user·unconfirmed");
  });

  it("a record without a seal (written before the seal existed, or by hand) is user·unverified", async () => {
    const { file, label } = await userDecision();
    await writeFile(file, (await readFile(file, "utf8")).replace(/^seal: .*\n/m, ""));
    expect(await label()).toBe("user·unverified");
  });
});

describe("evidence from another project", () => {
  it("is refused even by explicit ids", async () => {
    const { ledger, logs, root } = await setup();
    const dir = join(logs.claudeDir, "projects", ClaudeCodeLogs.projectDirName(`${root}-private`));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "sib.jsonl"), `${JSON.stringify({ type: "user", uuid: "sib-u", cwd: `${root}-private`, timestamp: "2026-11-25T00:00:00Z", message: { role: "user", content: "Toss로 가자" } })}\n`);
    const e = await refused(ledger.recordDecision({ ...agentDecision, decided_by: "user", evidence: [{ client: "claude-code", session: "sib", message: "sib-u" }] }, "cli"), "provenance_unverified");
    expect(e.details).toMatchObject({ evidence: [expect.objectContaining({ check: "other_project" })] });
    const codex = await refused(ledger.recordDecision({ ...agentDecision, decided_by: "user", evidence: [{ client: "codex", session: "33333333-cccc-4ddd-8eee-000000000003", message: "line:2" }] }, "cli"), "provenance_unverified");
    expect(codex.details).toMatchObject({ evidence: [expect.objectContaining({ check: "other_project" })] });
  });
});

describe("read responses are capped", () => {
  it("hand-edited long fields are cut, and the whole resume/search stays bounded", async () => {
    const { ledger, root } = await setup();
    for (let i = 0; i < 8; i++) await ledger.recordDecision({ ...agentDecision, choice: `결정 ${i}` }, "cli");
    const work = join(root, STORE_DIR, "work", "pay.md");
    await writeFile(work, (await readFile(work, "utf8")).replace("purpose: 결제 모듈 교체", `purpose: "${"long ".repeat(20000)}"`));
    for (const name of await readdir(join(root, STORE_DIR, "decisions"))) {
      const f = join(root, STORE_DIR, "decisions", name);
      await writeFile(f, (await readFile(f, "utf8")).replace(/^choice: (.*)$/m, `choice: "$1 ${"긴 선택 ".repeat(5000)}"`).replace("수수료가 낮다", "이유 ".repeat(20000)));
    }
    const resume = await ledger.resume({ work_id: "pay" });
    const resumeJson = JSON.stringify(resume);
    expect(resumeJson.length).toBeLessThanOrEqual(READ_LIMITS.resumeTotal);
    expect(resume.found && resume.work.purpose.length).toBeLessThanOrEqual(READ_LIMITS.purpose);
    expect(resume.found && resume.work.purpose.endsWith("…")).toBe(true);
    expect(resume.found && resume.decisions[0]!.choice.endsWith("…")).toBe(true);
    expect(resume.found && resume.decisions.length + resume.more_decisions).toBe(8);
    const search = await ledger.search({ include_history: true, limit: 50 });
    expect(JSON.stringify(search).length).toBeLessThanOrEqual(READ_LIMITS.searchTotal);
    expect(search.total).toBe(9);
  });
});
