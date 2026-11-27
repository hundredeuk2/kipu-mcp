// 194 F194-01: a lock is never taken from a live owner, only a dead one on this host is reclaimed,
// and release leaves someone else's lock alone.

import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { LockTimeoutError, withLock } from "../src/core/fsutil.ts";
import { Ledger } from "../src/core/ledger.ts";
import { FIXTURES, makeWorld } from "./helpers.ts";

const run = promisify(execFile);

async function lockDir() {
  const { base } = await makeWorld({ logs: false });
  const dir = join(base, "locks");
  await mkdir(dir, { recursive: true });
  return dir;
}

const owner = (pid: number, host = hostname(), token = "someone-else") => `${JSON.stringify({ pid, host, token, at: "2026-11-26T00:00:00.000Z" })}\n`;

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""]);
  await new Promise((r) => child.on("exit", r));
  return child.pid!;
}

describe("record locks", () => {
  it("never takes a live owner's lock, however old the file is", async () => {
    const dir = await lockDir();
    const path = join(dir, "work-x.lock");
    await writeFile(path, owner(process.pid));
    const hourAgo = new Date(Date.now() - 3_600_000);
    await utimes(path, hourAgo, hourAgo);
    await expect(withLock(dir, "work-x", async () => "ran", { waitMs: 300 })).rejects.toBeInstanceOf(LockTimeoutError);
    expect(await readFile(path, "utf8")).toBe(owner(process.pid));
  });

  it("reclaims the lock of a process on this host that is gone", async () => {
    const dir = await lockDir();
    const path = join(dir, "work-x.lock");
    await writeFile(path, owner(await deadPid()));
    expect(await withLock(dir, "work-x", async () => "ran", { waitMs: 300 })).toBe("ran");
    await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not reclaim an owner on another host, or a lock file it cannot read", async () => {
    const dir = await lockDir();
    await writeFile(join(dir, "a.lock"), owner(await deadPid(), "some-other-host"));
    await writeFile(join(dir, "b.lock"), "not json");
    await expect(withLock(dir, "a", async () => "ran", { waitMs: 200 })).rejects.toBeInstanceOf(LockTimeoutError);
    await expect(withLock(dir, "b", async () => "ran", { waitMs: 200 })).rejects.toBeInstanceOf(LockTimeoutError);
  });

  it("releases only its own lock", async () => {
    const dir = await lockDir();
    const path = join(dir, "work-x.lock");
    await withLock(dir, "work-x", async () => {
      await writeFile(path, owner(process.pid, hostname(), "intruder")); // someone replaced it meanwhile
    });
    expect(await readFile(path, "utf8")).toBe(owner(process.pid, hostname(), "intruder"));
  });

  it("doctor reports locks and --fix removes only dead owners'", async () => {
    const { root, logs } = await makeWorld({ logs: false });
    const ledger = new Ledger(root, { logs });
    await ledger.setWorkContext({ work_id: "w", purpose: "p" }, "cli");
    const locks = join(root, ".kipu", "locks");
    await writeFile(join(locks, "work-dead.lock"), owner(await deadPid()));
    await writeFile(join(locks, "work-live.lock"), owner(process.pid));
    expect((await ledger.doctor(false)).issues).toEqual(["locks/work-dead.lock: held by a dead owner (doctor --fix removes it)", "locks/work-live.lock: held by a alive owner"]);
    expect(await ledger.doctor(true)).toEqual({ issues: ["locks/work-live.lock: held by a alive owner"], fixed: 1 });
  });
});

describe("a writer that stalls longer than 10 s inside its lock (194 reproduction)", () => {
  it("keeps every successful change and supersedes exactly once", async () => {
    const { root, logs, env } = await makeWorld({ logs: false });
    const ledger = new Ledger(root, { logs });
    await ledger.setWorkContext({ work_id: "shared", purpose: "느린 쓰기" }, "setup");
    const old = await ledger.recordDecision({ work_id: "shared", choice: "first", reason: "seed", decided_by: "agent" }, "setup");
    const script = join(FIXTURES, "slow-writer.ts");

    const slow = spawn(process.execPath, [script, root, "slow", "11000", old.decision.id], { env });
    let slowOut = "";
    const bothLocked = new Promise<void>((resolve) =>
      slow.stdout.on("data", (chunk: Buffer) => {
        slowOut += chunk.toString();
        if (slowOut.includes("locked:work") && slowOut.includes("locked:decision")) resolve();
      }),
    );
    const slowDone = new Promise<void>((resolve) => slow.on("exit", () => resolve()));
    await bothLocked;
    const startedFast = Date.now();
    const fast = await run(process.execPath, [script, root, "fast", "0", old.decision.id], { env });
    await slowDone;

    const result = (out: string) => JSON.parse(out.slice(out.indexOf("result:") + 7)) as { work: string; supersede: string };
    expect(result(slowOut)).toEqual({ work: "updated", supersede: "superseded" });
    expect(result(fast.stdout)).toEqual({ work: "updated", supersede: "already_superseded" });
    expect(Date.now() - startedFast).toBeGreaterThan(9_000); // the fast writer waited instead of stealing

    const snap = await ledger.load();
    const history = snap.work.get("shared")!.history.filter((h) => h.field === "next_action").map((h) => h.to);
    expect(history).toEqual(["slow next", "fast next"]); // no lost history
    expect(snap.work.get("shared")!.next_action).toBe("fast next");
    expect([...snap.decisions.values()].filter((d) => d.supersedes === old.decision.id)).toHaveLength(1); // no fork
    expect((await ledger.doctor(false)).issues).toEqual([]);
  }, 60_000);
});
