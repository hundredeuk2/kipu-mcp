// 197: goal links between work items (parent, replaced_by) and the read-only goal map (contract v1).

import { execFile, execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { renderResume } from "../src/core/context.ts";
import { parseDocument } from "../src/core/frontmatter.ts";
import { classifyGitFailure } from "../src/core/activity.ts";
import { localIso, renderGoalTree } from "../src/core/graph.ts";
import { Ledger, LedgerError } from "../src/core/ledger.ts";
import { readUsage, summarizeUsage } from "../src/core/usage.ts";
import { STORE_DIR } from "../src/name.ts";
import { CLAUDE_SESSION, makeWorld, PKG_DIR } from "./helpers.ts";

// ── contract v1.1, as written in docs/goal-map.md (strict: no field beyond it) ──

const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/;
const stamp = z.string().regex(STAMP);
const id = z.string().min(1).max(64);
const GraphV1 = z
  .object({
    version: z.literal(1),
    minor: z.literal(1),
    generated_at: stamp,
    root: z.string().min(1),
    works: z.array(
      z
        .object({
          id,
          purpose: z.string(),
          status: z.enum(["active", "paused", "blocked", "done", "dropped"]),
          parent: id.nullable(),
          replaced_by: id.nullable(),
          next_action: z.string(),
          waiting_on_user: z.string().optional(),
          created_at: stamp,
          updated_at: stamp,
          top_level_confirmed: z.boolean(),
          last_event_at: stamp,
          parent_linked_late: z.boolean(),
          needs_update: z.array(z.enum(["closed_with_old_next"])).min(1).optional(),
        })
        .strict(),
    ),
    decisions: z.array(
      z
        .object({
          id,
          work: id,
          choice: z.string(),
          reason: z.string(),
          decided_by: z.enum(["user", "agent"]),
          provenance: z.enum(["user·log", "user·manual", "user·unconfirmed", "user·unverified", "agent"]),
          status: z.enum(["current", "superseded"]),
          supersedes: id.nullable(),
          superseded_by: id.nullable(),
          alternatives: z.array(z.string().max(200)).max(10),
          created_at: stamp,
          evidence: z.array(z.object({ client: z.enum(["claude-code", "codex", "manual"]), session: z.string().nullable(), message: z.string().nullable(), quote: z.string().max(200) }).strict()),
        })
        .strict(),
    ),
    events: z.array(
      z
        .object({
          at: stamp,
          kind: z.enum(["work_created", "status_changed", "next_changed", "parent_changed", "decision_recorded", "decision_superseded", "purpose_changed", "replaced_by_changed", "top_level_changed"]),
          work: id,
          ref: id.nullable(),
          from: z.string().nullable(),
          to: z.string(),
          reason: z.string(),
          client: z.string(),
        })
        .strict(),
    ),
    coverage: z
      .object({
        generated_at: stamp,
        last_record_at: stamp.nullable(),
        ledger_started_at: stamp.nullable(),
        files_read: z.number().int().min(0),
        files_skipped: z.array(z.object({ path: z.string(), reason: z.string() }).strict()),
        truncated: z.object({ works: z.number().int().min(0), decisions: z.number().int().min(0), events: z.number().int().min(0) }).strict(),
        activity_unavailable: z.enum(["git_not_found", "not_a_repository", "unsafe_repository", "git_timeout", "git_failed"]).optional(),
        entries_skipped: z.array(z.object({ path: z.string(), reason: z.string(), count: z.number().int().min(1) }).strict()),
      })
      .strict(),
    activity: z
      .array(z.object({ date: z.string().regex(/^\d{4}-\d\d-\d\d$/), commits: z.number().int().min(0), commits_linked: z.number().int().min(0), ledger_events: z.number().int().min(0) }).strict())
      .optional(),
    compactions: z
      .array(z.object({ at: stamp, client: z.enum(["claude-code", "codex"]), works: z.array(id).min(1), trigger: z.enum(["auto", "manual"]).nullable(), tokens_before: z.number().int().min(0).nullable(), tokens_after: z.number().int().min(0).nullable() }).strict())
      .optional(),
  })
  .strict();

async function setup() {
  const world = await makeWorld();
  let t = Date.parse("2026-11-26T09:00:00.000Z");
  const ledger = new Ledger(world.root, { logs: world.logs, now: () => new Date((t += 1000)) });
  return { ...world, ledger };
}

async function fails(p: Promise<unknown>, code: string, message?: RegExp) {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(LedgerError);
  expect((e as LedgerError).code).toBe(code);
  if (message) expect((e as LedgerError).message).toMatch(message);
}

const historyOf = async (root: string, id: string) => parseDocument(await readFile(join(root, STORE_DIR, "work", `${id}.md`), "utf8")).fm;

describe("parent: the goal a work serves", () => {
  it("is set on create or later, changes go to history, and it can be cleared", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "goal", purpose: "제품 정의" }, "cli");
    await ledger.setWorkContext({ work_id: "other", purpose: "다른 목표" }, "cli");
    const r = await ledger.setWorkContext({ work_id: "task", purpose: "지도 데이터", parent: "goal" }, "codex");
    expect(r.work).toMatchObject({ id: "task", parent: "goal" });
    const moved = await ledger.setWorkContext({ work_id: "task", parent: "other", reason: "목표를 옮겼다" }, "cli");
    expect(moved).toMatchObject({ status: "updated", changed: ["parent"] });
    await ledger.setWorkContext({ work_id: "task", parent: "" }, "cli");
    const fm = await historyOf(root, "task");
    expect(fm.parent).toBe("");
    expect(fm.history).toEqual([
      expect.objectContaining({ field: "created", to: "active" }),
      expect.objectContaining({ field: "parent", from: "", to: "goal", client: "codex" }),
      expect.objectContaining({ field: "parent", from: "goal", to: "other", reason: "목표를 옮겼다" }),
      expect.objectContaining({ field: "parent", from: "other", to: "" }),
    ]);
    expect((await ledger.setWorkContext({ work_id: "task", parent: "" }, "cli")).status).toBe("unchanged");
  });

  it("refuses a missing id, itself, a bad id and cycles of any length", async () => {
    const { ledger } = await setup();
    for (const w of ["a", "b", "c"]) await ledger.setWorkContext({ work_id: w, purpose: w }, "cli");
    await fails(ledger.setWorkContext({ work_id: "a", parent: "nope" }, "cli"), "unknown_work", /parent: no work item "nope"/);
    await fails(ledger.setWorkContext({ work_id: "new", purpose: "x", parent: "nope" }, "cli"), "unknown_work");
    await fails(ledger.setWorkContext({ work_id: "a", parent: "a" }, "cli"), "invalid_input", /own parent/);
    await fails(ledger.setWorkContext({ work_id: "a", parent: "../x" }, "cli"), "invalid_input");
    await ledger.setWorkContext({ work_id: "b", parent: "a" }, "cli");
    await fails(ledger.setWorkContext({ work_id: "a", parent: "b" }, "cli"), "invalid_input", /cycle: a → b → a/);
    await ledger.setWorkContext({ work_id: "c", parent: "b" }, "cli");
    await fails(ledger.setWorkContext({ work_id: "a", parent: "c" }, "cli"), "invalid_input", /cycle: a → c → b → a/);
    // a refused update leaves the file as it was
    expect((await ledger.goalGraph()).works.find((w) => w.id === "a")?.parent).toBeNull();
  });
});

describe("replaced_by: a goal switch", () => {
  it("goes with dropped and a reason; reopening needs it cleared", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "old", purpose: "SQLite 원장" }, "cli");
    await ledger.setWorkContext({ work_id: "new", purpose: "Markdown 원장" }, "cli");
    await fails(ledger.setWorkContext({ work_id: "old", replaced_by: "new" }, "cli"), "invalid_input", /dropped/);
    await fails(ledger.setWorkContext({ work_id: "old", status: "dropped", replaced_by: "new" }, "cli"), "reason_required");
    await fails(ledger.setWorkContext({ work_id: "old", status: "done", replaced_by: "new", reason: "x" }, "cli"), "invalid_input", /dropped/);
    const r = await ledger.setWorkContext({ work_id: "old", status: "dropped", replaced_by: "new", reason: "파일이 더 단순하다" }, "cli");
    expect(r).toMatchObject({ changed: ["status", "replaced_by"], work: { status: "dropped", replaced_by: "new" } });
    expect((await historyOf(root, "old")).history).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "status", to: "dropped", reason: "파일이 더 단순하다" }), expect.objectContaining({ field: "replaced_by", from: "", to: "new" })]),
    );
    await fails(ledger.setWorkContext({ work_id: "old", status: "active", reason: "다시" }, "cli"), "invalid_input", /clear replaced_by/);
    expect((await ledger.setWorkContext({ work_id: "old", status: "active", replaced_by: "", reason: "다시" }, "cli")).work).not.toHaveProperty("replaced_by");
  });

  it("refuses missing ids, itself and replacement cycles", async () => {
    const { ledger } = await setup();
    for (const w of ["a", "b"]) await ledger.setWorkContext({ work_id: w, purpose: w }, "cli");
    await fails(ledger.setWorkContext({ work_id: "a", status: "dropped", replaced_by: "zz", reason: "r" }, "cli"), "unknown_work");
    await fails(ledger.setWorkContext({ work_id: "a", status: "dropped", replaced_by: "a", reason: "r" }, "cli"), "invalid_input", /own replaced_by/);
    await ledger.setWorkContext({ work_id: "a", status: "dropped", replaced_by: "b", reason: "r" }, "cli");
    await fails(ledger.setWorkContext({ work_id: "b", status: "dropped", replaced_by: "a", reason: "r" }, "cli"), "invalid_input", /cycle: b → a → b/);
  });
});

describe("records written before 197 and hand edits", () => {
  const OLD = `---
id: legacy
purpose: 예전 작업
status: active
next_action: 계속
created_at: "2026-11-20T00:00:00.000Z"
updated_at: "2026-11-20T00:00:00.000Z"
client: cli
note: 사람이 더한 칸
history:
  - at: "2026-11-20T00:00:00.000Z"
    client: cli
    field: created
    from: ""
    to: active
    reason: ""
---

사람이 쓴 본문
`;

  it("a work without parent is top-level; updating it keeps extra keys and the body", async () => {
    const { ledger, root } = await setup();
    await mkdir(join(root, STORE_DIR, "work"), { recursive: true });
    await writeFile(join(root, STORE_DIR, "work", "legacy.md"), OLD);
    await ledger.setWorkContext({ work_id: "goal", purpose: "상위" }, "cli");
    expect((await ledger.goalGraph()).works.find((w) => w.id === "legacy")).toMatchObject({ parent: null, replaced_by: null });
    await ledger.setWorkContext({ work_id: "legacy", parent: "goal" }, "cli");
    const text = await readFile(join(root, STORE_DIR, "work", "legacy.md"), "utf8");
    expect(text).toContain("note: 사람이 더한 칸");
    expect(text).toContain("사람이 쓴 본문");
    expect(parseDocument(text).fm).toMatchObject({ parent: "goal", replaced_by: "" });
  });

  it("a bad id is a malformed file (skipped); a dangling link or a cycle is cut on read and reported by doctor", async () => {
    const { ledger, root } = await setup();
    await mkdir(join(root, STORE_DIR, "work"), { recursive: true });
    const work = (wid: string, extra: string) => OLD.replace("id: legacy", `id: ${wid}`).replace("note: 사람이 더한 칸", extra);
    await writeFile(join(root, STORE_DIR, "work", "bad.md"), work("bad", "parent: ../etc"));
    await writeFile(join(root, STORE_DIR, "work", "orphan.md"), work("orphan", "parent: gone"));
    await writeFile(join(root, STORE_DIR, "work", "x.md"), work("x", "parent: y"));
    await writeFile(join(root, STORE_DIR, "work", "y.md"), work("y", "parent: z"));
    await writeFile(join(root, STORE_DIR, "work", "z.md"), work("z", "parent: x"));
    const g = await ledger.goalGraph();
    expect(g.works.map((w) => w.id).sort()).toEqual(["orphan", "x", "y", "z"]);
    const parent = Object.fromEntries(g.works.map((w) => [w.id, w.parent]));
    expect(parent).toEqual({ orphan: null, x: null, y: "z", z: "x" }); // the cycle is cut at its smallest id
    const issues = (await ledger.doctor(false)).issues.join("\n");
    expect(issues).toContain('work/bad.md: bad id reference "../etc"');
    expect(issues).toContain('work/orphan.md: parent "gone" is not a recorded work item');
    expect(issues).toContain('work/x.md: parent "y" closes a cycle (x → y → z → x)');
    // resume and the tree terminate
    const r = await ledger.resume({ work_id: "y" });
    expect(r.found && r.work.goal_path?.map((p) => p.id)).toEqual(["z", "x"]);
    expect(renderGoalTree(g).split("\n")).toEqual(
      expect.arrayContaining(["x [active] 예전 작업 · goal link not recorded", "  z [active] 예전 작업", "    y [active] 예전 작업", "(1 record file(s) skipped — work/bad.md; see doctor)"]),
    );
    expect(g.coverage).toMatchObject({ files_read: 4, files_skipped: [{ path: "work/bad.md", reason: 'bad id reference "../etc"' }] });
  });
});

describe("goal map, contract v1", () => {
  const savedTz = process.env.TZ;
  afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  });

  async function filled() {
    const s = await setup();
    const { ledger } = s;
    await ledger.setWorkContext({ work_id: "product", purpose: "목표 지도 제품" }, "cli");
    await ledger.setWorkContext({ work_id: "model", purpose: "그래프 모델", parent: "product", next_action: "계약 v1" }, "claude-code");
    await ledger.setWorkContext({ work_id: "sqlite", purpose: "SQLite 저장" }, "cli");
    await ledger.setWorkContext({ work_id: "sqlite", status: "dropped", replaced_by: "model", reason: "Markdown으로" }, "cli");
    await ledger.setWorkContext({ work_id: "model", next_action: "시험" }, "claude-code");
    const d1 = await ledger.recordDecision({ work_id: "model", choice: "MCP 도구는 6개", reason: "작게", decided_by: "agent" }, "claude-code");
    const d2 = await ledger.recordDecision(
      { work_id: "product", choice: "Toss로 간다", reason: "수수료", decided_by: "user", evidence: [{ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" }] },
      "claude-code",
    );
    const d3 = await ledger.supersedeDecision({ old_id: d1.decision.id, choice: "MCP 도구는 7개", reason: "지도", change_reason: "목표 지도 도구가 필요", decided_by: "agent" }, "codex");
    return { ...s, d1, d2, d3 };
  }

  it("matches the contract exactly and carries goal links, provenance and supersessions", async () => {
    const { ledger, d1, d2, d3 } = await filled();
    const g = await ledger.goalGraph();
    expect(GraphV1.parse(g)).toEqual(g);
    expect(g.root).toBe("repo");
    expect(g.works.map((w) => [w.id, w.parent, w.replaced_by, w.status])).toEqual([
      ["product", null, null, "active"],
      ["model", "product", null, "active"],
      ["sqlite", null, "model", "dropped"],
    ]);
    const byId = Object.fromEntries(g.decisions.map((d) => [d.id, d]));
    expect(byId[d1.decision.id]).toMatchObject({ status: "superseded", superseded_by: d3.decision.id, supersedes: null, provenance: "agent" });
    expect(byId[d3.decision.id]).toMatchObject({ status: "current", supersedes: d1.decision.id, superseded_by: null });
    expect(byId[d2.decision.id]).toMatchObject({ decided_by: "user", provenance: "user·log", evidence: [{ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" }] });
    expect(byId[d2.decision.id]!.evidence[0]!.quote).toContain("[REDACTED]"); // masked, as stored
  });

  it("events are oldest first, one per history change and per decision, in the contract's kinds", async () => {
    const { ledger, d1, d2, d3 } = await filled();
    const g = await ledger.goalGraph();
    expect(g.events.map((e) => [e.kind, e.work, e.ref, e.from, e.to])).toEqual([
      ["work_created", "product", null, null, "active"],
      ["work_created", "model", null, null, "active"],
      ["parent_changed", "model", null, null, "product"],
      ["work_created", "sqlite", null, null, "active"],
      ["status_changed", "sqlite", null, "active", "dropped"],
      ["replaced_by_changed", "sqlite", null, null, "model"],
      ["next_changed", "model", null, "계약 v1", "시험"],
      ["decision_recorded", "model", d1.decision.id, null, "MCP 도구는 6개"],
      ["decision_recorded", "product", d2.decision.id, null, "Toss로 간다"],
      ["decision_superseded", "model", d3.decision.id, "MCP 도구는 6개", "MCP 도구는 7개"],
    ]);
    expect(g.events.find((e) => e.kind === "status_changed")).toMatchObject({ reason: "Markdown으로", client: "cli" });
    expect(g.events.at(-1)).toMatchObject({ reason: "목표 지도 도구가 필요", client: "codex" });
    const ms = g.events.map((e) => Date.parse(e.at));
    expect([...ms].sort((a, b) => a - b)).toEqual(ms);
  });

  it("times carry this machine's offset and name the same instant as the stored UTC", async () => {
    process.env.TZ = "Asia/Seoul";
    expect(localIso("2026-11-25T16:07:04.240Z")).toBe("2026-11-26T01:07:04.240+09:00");
    process.env.TZ = "America/New_York";
    expect(localIso("2026-07-01T12:00:00.000Z")).toBe("2026-07-01T08:00:00.000-04:00"); // daylight saving
    expect(localIso("2026-12-01T12:00:00.000Z")).toBe("2026-12-01T07:00:00.000-05:00");
    process.env.TZ = "Asia/Kolkata";
    expect(localIso("2026-11-26T00:00:00.000Z")).toBe("2026-11-26T05:30:00.000+05:30");
    process.env.TZ = "Asia/Seoul";
    const { ledger, root } = await filled();
    const g = await ledger.goalGraph();
    const stored = (await historyOf(root, "product")).created_at as string;
    expect(g.works[0]!.created_at.endsWith("+09:00")).toBe(true);
    expect(Date.parse(g.works[0]!.created_at)).toBe(Date.parse(stored));
  });

  it("resume shows the goals above a work; the hook text says where it is heading", async () => {
    const { ledger } = await filled();
    await ledger.setWorkContext({ work_id: "step", purpose: "스키마 시험", parent: "model" }, "cli");
    const r = await ledger.resume({ work_id: "step" });
    expect(r.found && r.work.goal_path).toEqual([
      { id: "model", purpose: "그래프 모델", status: "active" },
      { id: "product", purpose: "목표 지도 제품", status: "active" },
    ]);
    expect(renderResume(r)).toContain("Toward: model (그래프 모델) ‹ product (목표 지도 제품)");
    const dropped = await ledger.resume({ work_id: "sqlite" });
    expect(renderResume(dropped)).toContain("Replaced by: model");
    expect(renderGoalTree(await ledger.goalGraph())).toBe(
      [
        "product [active] 목표 지도 제품 (1 decision) · goal link not recorded",
        "  model [active] 그래프 모델 (1 decision)",
        "    step [active] 스키마 시험",
        "sqlite [dropped → model] SQLite 저장 · goal link not recorded",
      ].join("\n"),
    );
  });
});

describe("CLI graph and work set --parent", () => {
  const exec = promisify(execFile);
  const CLI = join(PKG_DIR, "src", "cli", "main.ts");
  const cli = (cwd: string, env: Record<string, string>, args: string[]) => exec(process.execPath, [CLI, ...args], { cwd, env });

  it("sets goal links and prints the graph as contract v1.1 JSON", async () => {
    const world = await makeWorld();
    await cli(world.root, world.env, ["work", "set", "--id", "goal", "--purpose", "상위 목표"]);
    await cli(world.root, world.env, ["work", "set", "--id", "task", "--purpose", "하위 작업", "--parent", "goal"]);
    const { stdout } = await cli(world.root, world.env, ["graph", "--json"]);
    const g = GraphV1.parse(JSON.parse(stdout));
    expect(g.works.find((w) => w.id === "task")?.parent).toBe("goal");
    expect((await cli(world.root, world.env, ["graph"])).stdout).toBe("goal [active] 상위 목표 · goal link not recorded\n  task [active] 하위 작업\n");
    const usage = await readFile(join(world.root, STORE_DIR, "usage.jsonl"), "utf8");
    expect(usage).toContain('"tool":"goal_graph"');
  });
});

// ── 2nd round: contract v1.1 (gaps and uncertainty in the data) ──

describe("contract v1.1: works say what is not recorded", () => {
  it("waiting_on_user is an optional work field of the contract, absent when nothing waits", async () => {
    const { ledger } = await setup();
    await ledger.setWorkContext({ work_id: "ask", purpose: "병합", waiting_on_user: "main 병합 승인" }, "cli");
    await ledger.setWorkContext({ work_id: "quiet", purpose: "조용함" }, "cli");
    const g = GraphV1.parse(await ledger.goalGraph({ activity: false }));
    expect(Object.fromEntries(g.works.map((w) => [w.id, w.waiting_on_user]))).toEqual({ ask: "main 병합 승인", quiet: undefined });
  });

  it("top_level is explicit; a parent and top_level exclude each other; linking up clears it", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "goal", purpose: "제품", top_level: true }, "cli");
    await ledger.setWorkContext({ work_id: "loose", purpose: "연결 안 적음" }, "cli");
    await fails(ledger.setWorkContext({ work_id: "x", purpose: "x", parent: "goal", top_level: true }, "cli"), "invalid_input", /one or the other/);
    await ledger.setWorkContext({ work_id: "task", purpose: "하위", parent: "goal" }, "cli");
    await fails(ledger.setWorkContext({ work_id: "task", top_level: true }, "cli"), "invalid_input", /clear it/);
    let g = await ledger.goalGraph({ activity: false });
    const confirmed = () => Object.fromEntries(g.works.map((w) => [w.id, w.top_level_confirmed]));
    expect(confirmed()).toEqual({ goal: true, loose: false, task: false });
    await ledger.setWorkContext({ work_id: "goal", parent: "loose", reason: "더 큰 목표 아래" }, "cli");
    await ledger.setWorkContext({ work_id: "task", parent: "", top_level: true }, "cli");
    g = await ledger.goalGraph({ activity: false });
    expect(confirmed()).toEqual({ goal: false, loose: false, task: true });
    expect((await historyOf(root, "goal")).history).toEqual([
      expect.objectContaining({ field: "created" }),
      expect.objectContaining({ field: "top_level", from: "false", to: "true" }),
      expect.objectContaining({ field: "parent", from: "", to: "loose" }),
      expect.objectContaining({ field: "top_level", from: "true", to: "false" }),
    ]);
  });

  it("parent_linked_late: false when linked at creation, true when attached later or by hand", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "goal", purpose: "목표" }, "cli");
    await ledger.setWorkContext({ work_id: "born", purpose: "처음부터 연결", parent: "goal" }, "cli");
    await ledger.setWorkContext({ work_id: "later", purpose: "나중에 연결" }, "cli");
    await ledger.setWorkContext({ work_id: "later", parent: "goal" }, "cli");
    const hand = (await readFile(join(root, STORE_DIR, "work", "born.md"), "utf8")).replace("id: born", "id: byhand").replace(/history:[\s\S]*?---/, "parent: goal\n---");
    await writeFile(join(root, STORE_DIR, "work", "byhand.md"), hand.replace(/^parent: goal\n/m, "").replace("---\n\n", "---\n"));
    const late = Object.fromEntries((await ledger.goalGraph({ activity: false })).works.map((w) => [w.id, w.parent_linked_late]));
    expect(late).toEqual({ goal: false, born: false, later: true, byhand: true });
  });

  it("last_event_at is the work's latest history entry or decision; purpose and replaced_by changes are events", async () => {
    const { ledger } = await setup();
    await ledger.setWorkContext({ work_id: "a", purpose: "처음 목적" }, "cli");
    await ledger.setWorkContext({ work_id: "b", purpose: "다른 작업" }, "cli");
    await ledger.setWorkContext({ work_id: "a", purpose: "고친 목적", reason: "범위를 좁혔다" }, "cli");
    await ledger.setWorkContext({ work_id: "a", status: "dropped", replaced_by: "b", reason: "b로" }, "cli");
    await ledger.setWorkContext({ work_id: "a", status: "active", replaced_by: "", reason: "되살림" }, "cli");
    const d = await ledger.recordDecision({ work_id: "b", choice: "B안", reason: "r", decided_by: "agent" }, "cli");
    const g = await ledger.goalGraph({ activity: false });
    const kinds = g.events.filter((e) => e.work === "a").map((e) => [e.kind, e.from, e.to]);
    expect(kinds).toEqual([
      ["work_created", null, "active"],
      ["purpose_changed", "처음 목적", "고친 목적"],
      ["status_changed", "active", "dropped"],
      ["replaced_by_changed", null, "b"],
      ["status_changed", "dropped", "active"],
      ["replaced_by_changed", "b", ""],
    ]);
    const a = g.works.find((w) => w.id === "a")!;
    const b = g.works.find((w) => w.id === "b")!;
    expect(a.last_event_at).toBe(g.events.filter((e) => e.work === "a").at(-1)!.at);
    expect(b.last_event_at).toBe(g.decisions.find((x) => x.id === d.decision.id)!.created_at);
  });
});

describe("contract v1.1: coverage", () => {
  it("separates when the graph was made from the last record, and counts what was read and left out", async () => {
    const { ledger, root } = await setup();
    expect((await ledger.goalGraph({ activity: false })).coverage).toMatchObject({ last_record_at: null, files_read: 0, files_skipped: [], truncated: { works: 0, decisions: 0, events: 0 } });
    await ledger.setWorkContext({ work_id: "a", purpose: "a" }, "cli");
    await writeFile(join(root, STORE_DIR, "work", "Bad Name.md"), "x");
    const g = await ledger.goalGraph({ activity: false });
    expect(Date.parse(g.coverage.generated_at)).toBeGreaterThan(Date.parse(g.coverage.last_record_at!));
    expect(g.coverage.generated_at).toBe(g.generated_at);
    expect(g.coverage.last_record_at).toBe(g.events.at(-1)!.at);
    expect(g.coverage).toMatchObject({ files_read: 1, files_skipped: [{ path: "work/Bad Name.md", reason: "file name is not a valid id" }] });
  });

  it("size limits keep the newest, count the rest, and never leave a link into what was cut", async () => {
    const { ledger } = await setup();
    await ledger.setWorkContext({ work_id: "old-goal", purpose: "오래된 목표" }, "cli");
    await ledger.setWorkContext({ work_id: "mid", purpose: "중간", parent: "old-goal" }, "cli");
    await ledger.setWorkContext({ work_id: "new", purpose: "최신", parent: "mid" }, "cli");
    for (const c of ["1", "2", "3"]) await ledger.recordDecision({ work_id: "new", choice: c, reason: "r", decided_by: "agent" }, "cli");
    const g = await ledger.goalGraph({ activity: false, limits: { works: 2, decisions: 2, events: 4 } });
    expect(GraphV1.parse(g)).toEqual(g);
    expect(g.works.map((w) => [w.id, w.parent])).toEqual([
      ["mid", null],
      ["new", "mid"],
    ]);
    expect(g.decisions.map((d) => d.choice)).toEqual(["2", "3"]);
    expect(g.events).toHaveLength(4);
    expect(g.events.at(-1)!.to).toBe("3");
    expect(g.coverage.truncated).toEqual({ works: 1, decisions: 1, events: 4 });
    expect(renderGoalTree(g)).toContain("(oldest left out: 1 work, 1 decisions, 4 events)");
  });
});

describe("contract v1.1: activity (commits per day, a stand-in signal)", () => {
  const savedTz = process.env.TZ;
  afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  });
  const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (cwd: string, env: Record<string, string>, ...args: string[]) => execFileSync("git", args, { cwd, env: { ...GIT_ENV, ...env }, stdio: "pipe" });

  it("counts commits, trailer-linked commits and ledger events per local date", async () => {
    process.env.TZ = "Asia/Seoul";
    const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-activity-")));
    const root = join(base, "repo");
    await mkdir(root);
    git(root, {}, "init", "-q", "-b", "main");
    const commit = (date: string, message: string) => git(root, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, "commit", "-q", "--allow-empty", "-m", message);
    commit("2026-11-24T10:00:00+09:00", "feat: a\n\nKipu-Work: 197");
    commit("2026-11-24T23:30:00+09:00", "fix: b");
    commit("2026-11-25T09:00:00+09:00", "docs: c\n\nDecision: d-abc\nCo-Authored-By: x <x@example.com>");
    commit("2026-11-25T16:00:00Z", "chore: d — the Decision: in the body is not a trailer\n\nmore text"); // 01:00 on the 26th in Seoul
    commit("2026-09-01T09:00:00+09:00", "long ago, outside the window\n\nKipu-Work: old");
    let t = Date.parse("2026-11-25T01:00:00Z"); // 10:00 on the 25th in Seoul
    const ledger = new Ledger(root, { logs: { claudeDir: join(base, "none"), codexDir: join(base, "none") }, now: () => new Date((t += 1000)) });
    await ledger.setWorkContext({ work_id: "197", purpose: "지도" }, "cli");
    await ledger.setWorkContext({ work_id: "197", next_action: "시험" }, "cli");
    const g = await ledger.goalGraph();
    expect(GraphV1.parse(g)).toEqual(g);
    expect(g.coverage.activity_unavailable).toBeUndefined();
    expect(g.activity).toEqual([
      { date: "2026-11-24", commits: 2, commits_linked: 1, ledger_events: 0 },
      { date: "2026-11-25", commits: 1, commits_linked: 1, ledger_events: 2 },
      { date: "2026-11-26", commits: 1, commits_linked: 0, ledger_events: 0 },
    ]);
  });

  it("no git, or not a repository: the graph is still made, activity is left out and coverage says why", async () => {
    const world = await makeWorld(); // .git is an empty folder: git refuses it
    const ledger = new Ledger(world.root, { logs: world.logs });
    await ledger.setWorkContext({ work_id: "a", purpose: "a" }, "cli");
    const missing = await ledger.goalGraph({ gitBin: join(world.base, "no-such-git") });
    expect(GraphV1.parse(missing)).toEqual(missing);
    expect(missing).not.toHaveProperty("activity");
    expect(missing.coverage.activity_unavailable).toBe("git_not_found");
    expect(missing.works).toHaveLength(1);
    const notRepo = await ledger.goalGraph();
    expect(notRepo).not.toHaveProperty("activity");
    expect(notRepo.coverage.activity_unavailable).toBe("not_a_repository");
    const skipped = await ledger.goalGraph({ activity: false });
    expect(skipped).not.toHaveProperty("activity");
    expect(skipped.coverage).not.toHaveProperty("activity_unavailable");
  });

});

describe("usage of graph: dev runs are marked and left out of the summary", () => {
  const exec = promisify(execFile);
  const CLI = join(PKG_DIR, "src", "cli", "main.ts");

  it("--purpose dev is logged as dev; stats does not count it; other purposes are refused", async () => {
    const world = await makeWorld();
    const run = (args: string[]) =>
      exec(process.execPath, [CLI, ...args], { cwd: world.root, env: world.env }).then(
        (r) => ({ code: 0, out: r.stdout }),
        (e: { code: number; stderr: string }) => ({ code: e.code, out: e.stderr }),
      );
    await run(["work", "set", "--id", "a", "--purpose", "a", "--top-level"]);
    await run(["graph", "--purpose", "dev"]);
    await run(["graph"]);
    expect(await run(["graph", "--purpose", "demo"])).toMatchObject({ code: 2 });
    const entries = await readUsage(join(world.root, STORE_DIR, "usage.jsonl"));
    expect(entries.filter((e) => e.tool === "goal_graph").map((e) => e.purpose ?? "real")).toEqual(["dev", "real"]);
    const stats = summarizeUsage(entries);
    expect(stats.by_tool.goal_graph?.calls).toBe(1);
    expect(stats.dev_excluded).toBe(1);
    expect((await run(["stats"])).out).toContain("1 dev run(s) not counted");
    expect((await run(["graph", "--json", "--no-activity"])).out).toContain('"top_level_confirmed": true');
  });
});

// ── 3rd round: verification 200 ──

describe("consumer rule: unknown event kinds are ignored", () => {
  const V1_KINDS = ["work_created", "status_changed", "next_changed", "parent_changed", "decision_recorded", "decision_superseded"] as const;
  // a v1 consumer: knows the six v1 kinds, strips fields it does not know
  const V1Event = z.object({ at: stamp, kind: z.enum(V1_KINDS), work: id, ref: id.nullable(), from: z.string().nullable(), to: z.string(), reason: z.string(), client: z.string() });
  const V1Consumer = z.object({ version: z.literal(1), works: z.array(z.object({ id, parent: id.nullable() })), events: z.array(V1Event) });
  const followingTheRule = (g: { events: Array<{ kind: string }> }) => ({ ...g, events: g.events.filter((e) => (V1_KINDS as readonly string[]).includes(e.kind)) });

  it("a v1 consumer that follows the rule reads a v1.1 graph; one that rejects unknown kinds does not", async () => {
    const { ledger } = await setup();
    await ledger.setWorkContext({ work_id: "a", purpose: "처음", top_level: true }, "cli");
    await ledger.setWorkContext({ work_id: "b", purpose: "b" }, "cli");
    await ledger.setWorkContext({ work_id: "a", purpose: "고침", status: "dropped", replaced_by: "b", reason: "b로" }, "cli");
    const g = await ledger.goalGraph({ activity: false });
    expect(new Set(g.events.map((e) => e.kind))).toEqual(new Set(["work_created", "top_level_changed", "purpose_changed", "status_changed", "replaced_by_changed"]));
    expect(V1Consumer.safeParse(g).success).toBe(false);
    const read = V1Consumer.parse(followingTheRule(g));
    expect(read.events.map((e) => e.kind)).toEqual(["work_created", "work_created", "status_changed"]);
  });
});

describe("freshness from the whole stored history; top_level_changed", () => {
  it("changing only top_level moves last_event_at and last_record_at, and is an event", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "a", purpose: "a" }, "cli");
    await ledger.recordDecision({ work_id: "a", choice: "c", reason: "r", decided_by: "agent" }, "cli");
    await ledger.setWorkContext({ work_id: "a", top_level: true }, "cli");
    const g = await ledger.goalGraph({ activity: false });
    const updated = (await historyOf(root, "a")).updated_at as string;
    expect(Date.parse(g.works[0]!.last_event_at)).toBe(Date.parse(updated));
    expect(Date.parse(g.coverage.last_record_at!)).toBe(Date.parse(updated));
    expect(g.events.at(-1)).toMatchObject({ kind: "top_level_changed", from: "false", to: "true" });
  });

  it("freshness does not shrink when the events list is cut to its size limit", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "a", purpose: "a" }, "cli");
    await ledger.setWorkContext({ work_id: "a", next_action: "1" }, "cli");
    await ledger.setWorkContext({ work_id: "b", purpose: "b" }, "cli");
    const g = await ledger.goalGraph({ activity: false, limits: { events: 1 } });
    expect(g.events.map((e) => e.work)).toEqual(["b"]);
    expect(Date.parse(g.works.find((w) => w.id === "a")!.last_event_at)).toBe(Date.parse((await historyOf(root, "a")).updated_at as string));
  });
});

describe("activity by author date, for choosing and counting", () => {
  const savedTz = process.env.TZ;
  afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  });
  const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

  it("200's A/B/C: author and committer dates disagree; the author date decides both", async () => {
    process.env.TZ = "Asia/Seoul";
    const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-authordate-")));
    const root = join(base, "repo");
    await mkdir(root);
    const git = (env: Record<string, string>, ...args: string[]) => execFileSync("git", args, { cwd: root, env: { ...GIT_ENV, ...env }, stdio: "pipe" });
    git({}, "init", "-q", "-b", "main");
    const commit = (author: string, committer: string, message: string) => git({ GIT_AUTHOR_DATE: author, GIT_COMMITTER_DATE: committer }, "commit", "-q", "--allow-empty", "-m", message);
    commit("2026-11-19T10:00:00+09:00", "2026-09-01T10:00:00+09:00", "A: written on the 19th, committed long ago\n\nKipu-Work: 197"); // in
    // B committed on a day of its own, so choosing or counting by committer date would show up as an extra 11-17 row
    commit("2026-09-02T10:00:00+09:00", "2026-11-17T11:00:00+09:00", "B: written long ago, committed on the 17th\n\nDecision: d-old"); // out
    commit("2026-11-18T10:00:00+09:00", "2026-11-18T10:00:00+09:00", "C: plain\n\nDecision: d-x in the body\n\nand a last plain paragraph"); // in, not linked
    const ledger = new Ledger(root, { logs: { claudeDir: join(base, "none"), codexDir: join(base, "none") }, now: () => new Date("2026-11-20T00:00:00+09:00") });
    const g = await ledger.goalGraph();
    expect(g.activity).toEqual([
      { date: "2026-11-18", commits: 1, commits_linked: 0, ledger_events: 0 },
      { date: "2026-11-19", commits: 1, commits_linked: 1, ledger_events: 0 },
    ]);
  });
});

describe("unreadable times are left out, never made up", () => {
  it("a work or decision whose own time cannot be read is skipped with the reason; one bad history entry drops only itself", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "goal", purpose: "목표" }, "cli");
    await ledger.setWorkContext({ work_id: "child", purpose: "하위", parent: "goal" }, "cli");
    await ledger.setWorkContext({ work_id: "ok", purpose: "정상" }, "cli");
    await ledger.setWorkContext({ work_id: "ok", next_action: "다음" }, "cli");
    await ledger.setWorkContext({ work_id: "ok", next_action: "그다음" }, "cli");
    const d = await ledger.recordDecision({ work_id: "ok", choice: "c", reason: "r", decided_by: "agent" }, "cli");
    const edit = async (rel: string, from: RegExp, to: string) => {
      const path = join(root, STORE_DIR, rel);
      await writeFile(path, (await readFile(path, "utf8")).replace(from, to));
    };
    await edit("work/goal.md", /^created_at: .*$/m, "created_at: not-a-date");
    await edit(`decisions/${d.decision.id}.md`, /^created_at: .*$/m, "created_at: 2026/11/26");
    const okFile = await readFile(join(root, STORE_DIR, "work", "ok.md"), "utf8");
    const nextAt = parseDocument(okFile).fm.history as Array<{ field: string; at: string }>;
    const second = nextAt.filter((h) => h.field === "next_action")[1]!.at; // the last change
    await writeFile(join(root, STORE_DIR, "work", "ok.md"), okFile.replace(`- at: "${second}"`, '- at: "yesterday"'));
    const g = await ledger.goalGraph({ activity: false });
    expect(GraphV1.parse(g)).toEqual(g);
    expect(g.works.map((w) => [w.id, w.parent])).toEqual([
      ["child", null],
      ["ok", null],
    ]);
    expect(g.decisions).toEqual([]);
    expect(g.coverage.files_skipped).toEqual([
      { path: "work/goal.md", reason: "unreadable time in created_at" },
      { path: `decisions/${d.decision.id}.md`, reason: "unreadable time in created_at" },
    ]);
    expect(g.coverage.entries_skipped).toEqual([{ path: "work/ok.md", reason: "history entries with an unreadable time", count: 1 }]);
    expect(g.coverage.files_read).toBe(2);
    const okEvents = g.events.filter((e) => e.work === "ok").map((e) => [e.kind, e.to]);
    expect(okEvents).toEqual([
      ["work_created", "active"],
      ["next_changed", "다음"],
    ]);
    // freshness from stored times only: the broken entry's time is not guessed, but the work's own updated_at is real
    expect(Date.parse(g.works.find((w) => w.id === "ok")!.last_event_at)).toBe(Date.parse(parseDocument(okFile).fm.updated_at as string));
    expect(Date.parse(second)).toBe(Date.parse(parseDocument(okFile).fm.updated_at as string));
  });
});

// ── 4th round: verification 201 (contract v1.1 addendum 2) ──

describe("coverage says 0 and 'before the ledger' plainly", () => {
  it("entries_skipped is [] when nothing was skipped; ledger_started_at is the earliest stored time", async () => {
    const { ledger, root } = await setup();
    const empty = await ledger.goalGraph({ activity: false });
    expect(empty.coverage).toMatchObject({ entries_skipped: [], ledger_started_at: null, last_record_at: null });
    await ledger.setWorkContext({ work_id: "a", purpose: "a" }, "cli");
    await ledger.setWorkContext({ work_id: "b", purpose: "b" }, "cli");
    await ledger.recordDecision({ work_id: "b", choice: "c", reason: "r", decided_by: "agent" }, "cli");
    const g = await ledger.goalGraph({ activity: false });
    expect(GraphV1.parse(g)).toEqual(g);
    expect(g.coverage.entries_skipped).toEqual([]);
    expect(Date.parse(g.coverage.ledger_started_at!)).toBe(Date.parse((await historyOf(root, "a")).created_at as string));
    expect(g.coverage.ledger_started_at).toBe(g.events[0]!.at);
    expect(Date.parse(g.coverage.ledger_started_at!)).toBeLessThan(Date.parse(g.coverage.last_record_at!));
  });

  it("an unreadable time does not become the ledger's start", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "a", purpose: "a" }, "cli");
    await ledger.setWorkContext({ work_id: "b", purpose: "b" }, "cli");
    const path = join(root, STORE_DIR, "work", "a.md");
    await writeFile(path, (await readFile(path, "utf8")).replace(/^created_at: .*$/m, 'created_at: "1970-01-01"'));
    const g = await ledger.goalGraph({ activity: false });
    expect(Date.parse(g.coverage.ledger_started_at!)).toBe(Date.parse((await historyOf(root, "b")).created_at as string));
  });
});

describe("activity_unavailable is a fixed code, never git's message", () => {
  const exec = promisify(execFile);
  const CLI = join(PKG_DIR, "src", "cli", "main.ts");
  const GIT_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

  async function gitRepo() {
    const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-gitfail-")));
    // a folder name like the ones that leaked in 201: a user name inside an absolute path
    const root = join(base, "-Users-someone-private", "repo");
    await mkdir(root, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: root, env: { ...process.env, ...GIT_ENV } });
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: root, env: { ...process.env, ...GIT_ENV } });
    const env = { PATH: process.env.PATH ?? "", HOME: join(base, "home"), CLAUDE_CONFIG_DIR: join(base, "none"), CODEX_HOME: join(base, "none"), ...GIT_ENV };
    await exec(process.execPath, [CLI, "work", "set", "--id", "a", "--purpose", "a"], { cwd: root, env });
    return { base, root, env };
  }

  it("a wrong GIT_DIR is ignored: activity is still the ledger repository's, and no path or user name is in the output", async () => {
    const { base, root, env } = await gitRepo();
    const { stdout } = await exec(process.execPath, [CLI, "graph", "--json", "--purpose", "dev"], { cwd: root, env: { ...env, GIT_DIR: join(base, "-Users-someone-private", "missing") } });
    const g = GraphV1.parse(JSON.parse(stdout));
    expect(g.coverage).not.toHaveProperty("activity_unavailable");
    expect(g.activity?.reduce((n, d) => n + d.commits, 0)).toBe(1);
    expect(stdout).not.toContain(base);
    expect(stdout).not.toContain("someone");
  });

  it("GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE naming another repository do not change whose history is read", async () => {
    const { base, root, env } = await gitRepo();
    const other = join(base, "other");
    await mkdir(other);
    for (const args of [["init", "-q"], ["commit", "-q", "--allow-empty", "-m", "o1"], ["commit", "-q", "--allow-empty", "-m", "o2"], ["commit", "-q", "--allow-empty", "-m", "o3"]]) {
      execFileSync("git", args, { cwd: other, env: { ...process.env, ...GIT_ENV } });
    }
    const pointed = { ...env, GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other, GIT_INDEX_FILE: join(other, ".git", "index") };
    const { stdout } = await exec(process.execPath, [CLI, "graph", "--json", "--purpose", "dev"], { cwd: root, env: pointed });
    const g = GraphV1.parse(JSON.parse(stdout));
    expect(g.activity?.reduce((n, d) => n + d.commits, 0)).toBe(1); // the ledger repository's one commit, not the other's three
  });

  it("dubious ownership (git refuses a repository it does not trust): unsafe_repository, nothing else", async () => {
    const { base, root, env } = await gitRepo();
    // git's own test switch for "owned by someone else"; the real case is a repository owned by another user
    const { stdout } = await exec(process.execPath, [CLI, "graph", "--json", "--purpose", "dev"], { cwd: root, env: { ...env, GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" } });
    const g = GraphV1.parse(JSON.parse(stdout));
    expect(g.coverage.activity_unavailable).toBe("unsafe_repository");
    expect(stdout).not.toContain(base);
    expect(stdout).not.toContain("someone");
  });

  it("other failures fall into fixed codes", () => {
    expect(classifyGitFailure({ code: "ENOENT" }, "")).toBe("git_not_found");
    expect(classifyGitFailure({ killed: true }, "")).toBe("git_timeout");
    expect(classifyGitFailure({ code: 128 }, "fatal: not a git repository (or any of the parent directories): .git")).toBe("not_a_repository");
    expect(classifyGitFailure({ code: 128 }, "fatal: detected dubious ownership in repository at '/Users/someone/repo'")).toBe("unsafe_repository");
    expect(classifyGitFailure({ code: 128 }, "fatal: bad revision '/Users/someone/x'")).toBe("git_failed");
  });
});

// ── 5th round: alternatives for screen 202 ──

describe("decisions carry their recorded alternatives", () => {
  it("as recorded, in order; [] when none were recorded; a superseding decision has its own", async () => {
    const { ledger } = await setup();
    await ledger.setWorkContext({ work_id: "pay", purpose: "결제" }, "cli");
    const none = await ledger.recordDecision({ work_id: "pay", choice: "Toss", reason: "수수료", decided_by: "agent" }, "cli");
    const two = await ledger.recordDecision({ work_id: "pay", choice: "세션 쿠키", reason: "폐기 쉬움", alternatives: ["JWT", "서버 세션 DB"], decided_by: "agent" }, "cli");
    const next = await ledger.supersedeDecision({ old_id: two.decision.id, choice: "JWT", reason: "모바일", change_reason: "앱 지원", alternatives: ["세션 쿠키"], decided_by: "agent" }, "cli");
    const g = await ledger.goalGraph({ activity: false });
    expect(GraphV1.parse(g)).toEqual(g);
    const alt = Object.fromEntries(g.decisions.map((d) => [d.id, d.alternatives]));
    expect(alt).toEqual({ [none.decision.id]: [], [two.decision.id]: ["JWT", "서버 세션 DB"], [next.decision.id]: ["세션 쿠키"] });
  });

  it("hand-edited alternatives are bounded like the rest of the output (one item, too long, too many)", async () => {
    const { ledger, root } = await setup();
    await ledger.setWorkContext({ work_id: "pay", purpose: "결제" }, "cli");
    const a = await ledger.recordDecision({ work_id: "pay", choice: "a", reason: "r", alternatives: ["x"], decided_by: "agent" }, "cli");
    const b = await ledger.recordDecision({ work_id: "pay", choice: "b", reason: "r", alternatives: ["y"], decided_by: "agent" }, "cli");
    const edit = async (did: string, block: string) => {
      const path = join(root, STORE_DIR, "decisions", `${did}.md`);
      await writeFile(path, (await readFile(path, "utf8")).replace(/^alternatives:\n(  - .*\n)+/m, block));
    };
    await edit(a.decision.id, `alternatives: 하나만 적은 대안\n`);
    await edit(b.decision.id, `alternatives:\n${Array.from({ length: 12 }, (_, i) => `  - ${i === 0 ? "가".repeat(300) : `대안 ${i}`}\n`).join("")}`);
    const g = await ledger.goalGraph({ activity: false });
    expect(GraphV1.parse(g)).toEqual(g);
    const byId = Object.fromEntries(g.decisions.map((d) => [d.id, d.alternatives]));
    expect(byId[a.decision.id]).toEqual(["하나만 적은 대안"]);
    expect(byId[b.decision.id]).toHaveLength(10);
    expect(byId[b.decision.id]![0]!.endsWith("…")).toBe(true);
    expect(Array.from(byId[b.decision.id]![0]!).length).toBeLessThanOrEqual(200);
  });
});

describe("compactions: where an agent's context was compacted", () => {
  async function world(start: string) {
    const w = await makeWorld();
    let t = Date.parse(start);
    const clock = { set: (iso: string) => (t = Date.parse(iso)) };
    const ledger = new Ledger(w.root, { logs: w.logs, now: () => new Date((t += 1000)) });
    return { ...w, ledger, clock };
  }

  it("marks this project's compactions in both clients, only while the ledger existed", async () => {
    const { ledger, clock } = await world("2026-11-20T09:00:00.000Z");
    await ledger.setWorkContext({ work_id: "a", purpose: "A", top_level: true }, "cli");
    clock.set("2026-11-23T09:00:00.000Z");
    const g = await ledger.goalGraph({ activity: false });
    expect(GraphV1.parse(g)).toEqual(g);
    // the Claude Code session's manual /compact and this project's Codex rollout; the other project's rollout is not here
    expect(g.compactions?.map((c) => [c.client, c.works, c.trigger, c.tokens_before, c.tokens_after])).toEqual([
      ["claude-code", ["a"], "manual", 180000, 12000],
      ["codex", ["a"], null, null, null],
    ]);
    expect(JSON.stringify(g.compactions)).not.toContain("11111111-aaaa"); // no session ids in a graph meant to be shared
    expect(g.compactions?.[0]?.at).toBe(localIso("2026-11-20T10:08:00.000Z"));
    expect((await ledger.goalGraph({ activity: false, compactions: false })).compactions).toBeUndefined();

    const later = await world("2026-11-22T09:00:00.000Z");
    await later.ledger.setWorkContext({ work_id: "a", purpose: "A", top_level: true }, "cli");
    expect((await later.ledger.goalGraph({ activity: false })).compactions).toBeUndefined(); // both happened before it started
  });

  it("with human_session_paths, only the person's own sessions", async () => {
    const { ledger, clock, root, base } = await world("2026-11-20T09:00:00.000Z");
    await ledger.setWorkContext({ work_id: "a", purpose: "A", top_level: true }, "cli");
    await writeFile(join(root, STORE_DIR, "config.json"), JSON.stringify({ human_session_paths: [join(base, "elsewhere")] }));
    clock.set("2026-11-23T09:00:00.000Z");
    expect((await ledger.goalGraph({ activity: false })).compactions).toBeUndefined();
  });

  it("keeps only marks of sessions that wrote here, on what they wrote, in time order", async () => {
    const w = await makeWorld();
    let t = Date.parse("2026-11-20T09:00:00.000Z");
    const mark = (at: string, works: string[], decisions: string[] = []) => ({ client: "claude-code" as const, session: "s", at, trigger: "auto" as const, tokens_before: 10, tokens_after: 1, wrote: { works, decisions } });
    const source = { read: async () => [mark("2026-11-21T00:00:00.000Z", ["b", "nope"]), mark("2026-11-20T12:00:00.000Z", [], ["DECISION"]), mark("2026-11-20T11:00:00.000Z", ["unknown"])] };
    const ledger = new Ledger(w.root, { logs: w.logs, now: () => new Date((t += 1000)) }, { compactions: source });
    await ledger.setWorkContext({ work_id: "a", purpose: "A", top_level: true }, "cli");
    await ledger.setWorkContext({ work_id: "b", purpose: "B", parent: "a" }, "cli");
    const d = await ledger.recordDecision({ work_id: "a", choice: "c", reason: "r", decided_by: "agent" }, "cli");
    const decisionId = (d as { decision: { id: string } }).decision.id;
    source.read = async () => [mark("2026-11-21T00:00:00.000Z", ["b", "nope"]), mark("2026-11-20T12:00:00.000Z", [], [decisionId]), mark("2026-11-20T11:00:00.000Z", ["unknown"])];
    t = Date.parse("2026-11-23T09:00:00.000Z");
    const g = await ledger.goalGraph({ activity: false });
    // a superseded decision's id reaches its work; a session that wrote nothing on this map is not drawn
    expect(g.compactions?.map((c) => c.works)).toEqual([["a"], ["b"]]);
  });

  it("draws a compaction as a dashed mark across the lanes its session wrote to, the others running on", async () => {
    const { ledger, clock, root } = await world("2026-11-20T09:00:00.000Z");
    await ledger.setWorkContext({ work_id: "a", purpose: "A", top_level: true }, "cli");
    await ledger.setWorkContext({ work_id: "b", purpose: "B", parent: "a" }, "cli");
    clock.set("2026-11-23T09:00:00.000Z");
    const { MapReader } = await import("../src/live/map.ts");
    const map = await new MapReader(root, ledger).read({ format: "rows" });
    if (map.status !== "ok" || map.format !== "rows") throw new Error("expected rows");
    const rows = map.rows.filter((r) => r.node?.kind === "compaction");
    expect(rows.map((r) => [r.node!.label, r.node!.title])).toEqual([
      ["Context compacted", "Codex · a"],
      ["Context compacted", "Claude Code · manual · 180k → 12k tokens · a"],
    ]);
    for (const r of rows) {
      expect(r.cells[0]!.text).toBe("┼"); // the sessions wrote to "a": its lane is crossed
      expect(r.cells[1]!.text).toBe("┄");
      expect(r.cells.slice(2).every((c) => c.text !== "┼")).toBe(true); // "b" was not theirs
    }
    const page = await new MapReader(root, ledger).read({ format: "html" });
    if (page.status !== "ok" || page.format !== "html") throw new Error("expected html");
    expect(page.html).toContain("where an agent’s context was compacted");
  });
});

describe("compaction marks and reused lanes", () => {
  it("marks a work's lane only while that work runs there, not another work reusing it", async () => {
    const { parseGraph } = await import("../src/view/model.ts");
    const { layoutGoalMap } = await import("../src/view/layout.ts");
    const { textGraph } = await import("../src/view/text.ts");
    const at = (s: number) => new Date(Date.parse("2026-11-20T09:00:00.000Z") + s * 1000).toISOString();
    const work = (id: string, created: number, updated: number, status: string, parent: string | null) => ({ id, purpose: id, status, parent, replaced_by: null, next_action: "", created_at: at(created), updated_at: at(updated), top_level_confirmed: parent === null, last_event_at: at(updated), parent_linked_late: false });
    const ev = (s: number, kind: string, w: string, to: string, from: string | null = null) => ({ at: at(s), kind, work: w, ref: null, from, to, reason: "", client: "cli" });
    // B (t1..t3) and C (t8..) are children of A and reuse one lane; the session compacted at t2 and wrote only C
    const g = parseGraph({
      version: 1, minor: 1, root: "r", generated_at: at(20),
      works: [work("A", 0, 0, "active", null), work("B", 1, 3, "done", "A"), work("C", 8, 8, "active", "A")],
      decisions: [],
      events: [ev(0, "work_created", "A", "active"), ev(1, "work_created", "B", "active"), ev(3, "status_changed", "B", "done", "active"), ev(8, "work_created", "C", "active")],
      coverage: { ledger_started_at: at(0) },
      compactions: [{ at: at(2), client: "claude-code", works: ["C"], trigger: "auto", tokens_before: null, tokens_after: null }],
    });
    const layout = layoutGoalMap(g, Date.parse(at(20)));
    const lane = (id: string) => layout.nodes.find((n) => n.id === "work-" + id)!.x;
    expect(lane("B")).toBe(lane("C")); // the reused lane
    expect(layout.compactions[0]!.xs).toEqual([]); // C did not run there yet: B's line is not marked
    const row = textGraph(layout, g).rows.find((r) => r.node?.kind === "compaction")!;
    expect(row.cells.some((c) => c.text === "┼")).toBe(false);
    expect(row.node!.title).toContain("C"); // the row still says whose session it was
  });
});
