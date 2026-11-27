import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STORE_DIR } from "../src/name.ts";
import { CLAUDE_SESSION, makeWorld } from "./helpers.ts";
import { call, connect, MCP_TOOLS } from "./mcp-client.ts";


describe("stdio MCP server", () => {
  it("lists six short tools", async () => {
    const world = await makeWorld();
    const client = await connect(world);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(MCP_TOOLS);
    const size = JSON.stringify(tools).length;
    // budget check; the exact token estimate is in the report
    expect(size).toBeLessThan(9000);
  });

  it("runs the five ledger tools end to end and records the client", async () => {
    const world = await makeWorld();
    const client = await connect(world, { name: "claude-code" });

    const empty = await call(client, "resume_context");
    expect(empty.body).toEqual({ found: false, message: "No active work item is recorded." });

    const w = await call(client, "set_work_context", { work_id: "pay", purpose: "결제 모듈 교체", next_action: "Toss SDK 붙이기" });
    expect(w.body).toMatchObject({ status: "created", work: { id: "pay" } });

    const refused = await call(client, "record_decision", { work_id: "pay", choice: "Toss", reason: "수수료", decided_by: "user" });
    expect(refused).toMatchObject({ isError: true, body: { error: "provenance_unverified" } });

    const picks = await call(client, "find_evidence", { contains: "Toss" });
    expect(picks.body.messages).toEqual([expect.objectContaining({ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" })]);
    expect(JSON.stringify(picks.body)).not.toContain("sk-ant-api03");

    const d = await call(client, "record_decision", {
      work_id: "pay",
      choice: "Toss로 간다",
      reason: "수수료가 낮다",
      decided_by: "user",
      evidence: [{ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" }],
      request_key: "k-1",
    });
    expect(d.body).toMatchObject({ status: "recorded", decision: { provenance: "user·log" } });
    const again = await call(client, "record_decision", { work_id: "pay", choice: "Toss로 간다", reason: "수수료가 낮다", decided_by: "agent", request_key: "k-1" });
    expect(again.body).toMatchObject({ status: "exists", decision: { id: d.body.decision.id } });

    const manual = await call(client, "record_decision", { work_id: "pay", choice: "x", reason: "y", decided_by: "user", evidence: [{ client: "manual", quote: "내가 정함" }] });
    expect(manual.isError).toBe(true); // manual evidence is not accepted over MCP (enum + rule)

    const s = await call(client, "supersede_decision", { old_id: d.body.decision.id, choice: "Stripe", reason: "해외 결제", change_reason: "해외 사용자", decided_by: "agent" });
    expect(s.body).toMatchObject({ status: "superseded", old_id: d.body.decision.id });

    const found = await call(client, "search_records", { query: "Toss", include_history: true });
    expect(found.body.items).toEqual([
      expect.objectContaining({ id: d.body.decision.id, status: "superseded", provenance: "user·log" }),
      expect.objectContaining({ kind: "work", id: "pay" }), // its next action mentions Toss
    ]);

    const resume = await call(client, "resume_context", {});
    expect(resume.body).toMatchObject({
      found: true,
      work: { id: "pay", next_action: "Toss SDK 붙이기" },
      decisions: [{ choice: "Stripe", provenance: "agent" }],
      recent_supersessions: [{ old_id: d.body.decision.id, change_reason: "해외 사용자" }],
    });

    const file = await readFile(join(world.root, STORE_DIR, "decisions", `${s.body.decision.id}.md`), "utf8");
    expect(file).toContain("client: claude-code");
    const usage = (await readFile(join(world.root, STORE_DIR, "usage.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(usage.every((u) => u.client === "claude-code" && Object.keys(u).sort().join() === "at,client,count,ok,tool")).toBe(true);
    expect(usage.map((u) => u.tool)).toContain("supersede_decision");
  });

  it("labels Codex and 2025-era (initialize) clients too", async () => {
    const world = await makeWorld();
    const client = await connect(world, { name: "codex-mcp-client", legacy: true });
    await call(client, "set_work_context", { work_id: "x", purpose: "p" });
    expect(await readFile(join(world.root, STORE_DIR, "work", "x.md"), "utf8")).toContain("client: codex");
  });

  it("refuses to write when started outside a repository", async () => {
    const world = await makeWorld();
    const client = await connect(world, { cwd: world.base });
    const r = await call(client, "set_work_context", { purpose: "p" });
    expect(r).toMatchObject({ isError: true, body: { error: "no_repo" } });
  });
});
