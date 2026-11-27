import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { Ledger } from "../src/core/ledger.ts";
import { STORE_DIR } from "../src/name.ts";
import { FIXTURES, makeWorld } from "./helpers.ts";

const run = promisify(execFile);

it("two processes writing the same store lose nothing and duplicate nothing", async () => {
  const { root, logs, env } = await makeWorld({ logs: false });
  const ledger = new Ledger(root, { logs });
  await ledger.setWorkContext({ work_id: "shared", purpose: "동시 쓰기" }, "setup");
  const old = await ledger.recordDecision({ work_id: "shared", choice: "first", reason: "seed", decided_by: "agent" }, "setup");
  const rounds = 12;

  const outputs = await Promise.all(
    ["alpha", "beta"].map((label) => run(process.execPath, [join(FIXTURES, "writer.ts"), root, label, String(rounds), old.decision.id], { env })),
  );
  const results = outputs.map((o) => JSON.parse(o.stdout) as { supersede: string; recorded: number; duplicates: number; updates: number });

  // exactly one supersede wins, the other is told who won
  expect(results.map((r) => r.supersede).sort()).toEqual(["already_superseded", "superseded"]);
  // each retry key recorded once; its twin call came back as a duplicate
  for (const r of results) expect(r).toMatchObject({ recorded: rounds, duplicates: rounds, updates: rounds });

  const snap = await ledger.load();
  expect(snap.warnings).toEqual([]);
  expect(snap.decisions.size).toBe(1 + 2 * rounds + 1);
  const work = snap.work.get("shared")!;
  expect(work.history.filter((h) => h.field === "next_action")).toHaveLength(2 * rounds);
  expect(snap.decisions.get(old.decision.id)).toMatchObject({ status: "superseded" });
  expect((await ledger.doctor(false)).issues).toEqual([]);
  // no temp files or locks left behind
  expect(await readdir(join(root, STORE_DIR, "tmp"))).toEqual([]);
  expect(await readdir(join(root, STORE_DIR, "locks"))).toEqual([]);
});
