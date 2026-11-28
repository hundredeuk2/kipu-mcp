// One record in full (Ledger.show, `kipu show`, search_records with an id): what a point on the map was.

import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { Ledger, LedgerError } from "../src/core/index.ts";
import { CLAUDE_SESSION, makeWorld, PKG_DIR } from "./helpers.ts";
import { call, connect } from "./mcp-client.ts";

const exec = promisify(execFile);
const CLI = join(PKG_DIR, "src", "cli", "main.ts");

async function pay() {
  const world = await makeWorld();
  const ledger = new Ledger(world.root, { logs: world.logs });
  await ledger.setWorkContext({ work_id: "pay", purpose: "결제 모듈 교체", next_action: "Toss SDK 붙이기", top_level: true }, "cli");
  const stripe = await ledger.recordDecision({ work_id: "pay", choice: "Stripe", reason: "문서가 좋다", alternatives: ["Toss"], refs: ["src/pay.ts"], decided_by: "agent" }, "cli");
  const toss = await ledger.supersedeDecision(
    { old_id: stripe.decision.id, choice: "Toss로 간다", reason: "수수료가 낮다", change_reason: "수수료 비교", decided_by: "user", evidence: [{ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" }] },
    "claude-code",
  );
  const kakao = await ledger.supersedeDecision({ old_id: toss.decision.id, choice: "KakaoPay", reason: "간편결제", change_reason: "고객 요청", decided_by: "agent" }, "cli");
  return { world, ledger, ids: [stripe.decision.id, toss.decision.id, kakao.decision.id] };
}

describe("one record in full", () => {
  it("a decision: reason, alternatives, files, who decided with the evidence, and its whole replacement chain", async () => {
    const { ledger, ids } = await pay();
    const r = await ledger.show(ids[1]!);
    if (r?.kind !== "decision") throw new Error("expected a decision");
    expect(r).toMatchObject({ id: ids[1], work: "pay", choice: "Toss로 간다", reason: "수수료가 낮다", change_reason: "수수료 비교", decided_by: "user", provenance: "user·log", status: "superseded" });
    expect(r.evidence[0]).toMatchObject({ client: "claude-code", session: CLAUDE_SESSION, message: "u-1" });
    expect(r.evidence[0]!.quote).not.toContain("sk-ant-api03"); // the stored quote stays masked
    // oldest first, itself included, whichever link you open
    expect(r.chain.map((c) => [c.id, c.status])).toEqual([
      [ids[0], "superseded"],
      [ids[1], "superseded"],
      [ids[2], "current"],
    ]);
    const first = await ledger.show(ids[0]!);
    expect(first?.kind === "decision" && first.chain.map((c) => c.id)).toEqual(ids);
    expect(first?.kind === "decision" && [first.alternatives, first.refs]).toEqual([["Toss"], ["src/pay.ts"]]);
  });

  it("a work: state, the decisions in force, and its newest history with why", async () => {
    const { ledger, ids } = await pay();
    for (let i = 0; i < 22; i++) await ledger.setWorkContext({ work_id: "pay", next_action: `단계 ${i}`, reason: `진행 ${i}` }, "cli");
    const r = await ledger.show("pay");
    if (r?.kind !== "work") throw new Error("expected a work");
    expect(r).toMatchObject({ id: "pay", purpose: "결제 모듈 교체", status: "active", next_action: "단계 21" });
    expect(r.decisions.map((d) => d.id)).toEqual([ids[2]]); // only the one in force
    expect(r.history).toHaveLength(20);
    expect(r.history_omitted).toBeGreaterThan(0);
    expect(r.history.at(-1)).toMatchObject({ field: "next_action", to: "단계 21", reason: "진행 21" });
  });

  it("a work and a decision sharing an id: kind says which, and without it the answer is refused", async () => {
    const { ledger, ids } = await pay();
    await ledger.setWorkContext({ work_id: ids[0]!, purpose: "같은 이름의 작업", top_level: true }, "cli");
    await expect(ledger.show(ids[0]!)).rejects.toBeInstanceOf(LedgerError);
    expect(await ledger.show(ids[0]!, "work")).toMatchObject({ kind: "work", purpose: "같은 이름의 작업" });
    expect(await ledger.show(ids[0]!, "decision")).toMatchObject({ kind: "decision", choice: "Stripe" });
    expect(await ledger.show("pay", "decision")).toBeNull();
  });

  it("a long chain shows ten on each side; a link written on one side only is still followed both ways", async () => {
    const world = await makeWorld({ logs: false });
    const ledger = new Ledger(world.root, { logs: world.logs });
    await ledger.setWorkContext({ work_id: "w", purpose: "w", top_level: true }, "cli");
    const ids = [(await ledger.recordDecision({ work_id: "w", choice: "c0", reason: "r", decided_by: "agent" }, "cli")).decision.id];
    for (let i = 1; i < 25; i++) ids.push((await ledger.supersedeDecision({ old_id: ids.at(-1)!, choice: `c${i}`, reason: "r", change_reason: "c", decided_by: "agent" }, "cli")).decision.id);
    const mid = await ledger.show(ids[12]!);
    if (mid?.kind !== "decision") throw new Error("expected a decision");
    expect(mid.chain).toHaveLength(21);
    expect(mid.chain_omitted).toEqual({ before: 2, after: 2 });
    // hand edit: the newer record forgets what it replaced, the older one still names it
    const file = join(world.root, ".kipu", "decisions", `${ids[1]}.md`);
    await writeFile(file, (await readFile(file, "utf8")).replace(/^supersedes: .*$/m, 'supersedes: ""'));
    const second = await ledger.show(ids[1]!);
    expect(second?.kind === "decision" && second.chain[0]!.id).toBe(ids[0]);
  });

  it("a work with many decisions in force shows the newest 20 and says how many more", async () => {
    const world = await makeWorld({ logs: false });
    let t = Date.parse("2026-11-20T09:00:00.000Z");
    const ledger = new Ledger(world.root, { logs: world.logs, now: () => new Date((t += 1000)) });
    await ledger.setWorkContext({ work_id: "many", purpose: "많은 결정", top_level: true }, "cli");
    for (let i = 0; i < 23; i++) await ledger.recordDecision({ work_id: "many", choice: `결정 ${i}`, reason: "r", decided_by: "agent" }, "cli");
    const r = await ledger.show("many");
    if (r?.kind !== "work") throw new Error("expected a work");
    expect(r.decisions).toHaveLength(20);
    expect(r.decisions_omitted).toBe(3);
    expect(r.decisions[0]!.choice).toBe("결정 22"); // newest first
  });

  it("nothing for an unknown id; a malformed id is refused", async () => {
    const { ledger } = await pay();
    expect(await ledger.show("nope")).toBeNull();
    await expect(ledger.show("../etc")).rejects.toBeInstanceOf(LedgerError);
  });

  it("from the CLI as readable lines (and JSON), and over MCP through search_records with an id", async () => {
    const { world, ids } = await pay();
    const run = (args: string[]) => exec(process.execPath, [CLI, ...args], { cwd: world.root, env: world.env });
    const text = (await run(["show", ids[1]!])).stdout;
    expect(text).toContain("Toss로 간다");
    expect(text).toMatch(/chain\s+Stripe .*→  ▸ Toss로 간다 .*→  KakaoPay/);
    expect(JSON.parse((await run(["show", "pay", "--json"])).stdout)).toMatchObject({ kind: "work", id: "pay" });
    await expect(run(["show", "nope"])).rejects.toThrow();

    const client = await connect(world, { name: "claude-code" });
    const found = await call(client, "search_records", { id: ids[2] });
    expect(found.body).toMatchObject({ found: true, record: { kind: "decision", choice: "KakaoPay", status: "current" } });
    expect((await call(client, "search_records", { id: "nope" })).body).toMatchObject({ found: false });
    // id opens one record: search fields with it are refused rather than silently ignored
    expect(await call(client, "search_records", { id: ids[2], query: "Toss" })).toMatchObject({ isError: true, body: { error: "invalid_input" } });
    expect((await call(client, "search_records", { id: "pay", kind: "work" })).body).toMatchObject({ found: true, record: { kind: "work" } });
    expect((await run(["show", "pay", "--kind", "decision"]).catch((e: { code: number }) => e.code))).toBe(1);
  });
});
