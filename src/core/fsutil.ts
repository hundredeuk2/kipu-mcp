// File primitives that keep several stdio processes (one per client) safe on the same store.
// - replace: temp file + rename (readers never see a half-written file)
// - create: temp file + link (fails with EEXIST instead of overwriting, so ids never collide)
// - lock: one lock file per record that names its owner (pid, host, token). A lock is never taken
//   from a live owner, however long it holds it. Only an owner on this host whose process is gone is
//   reclaimed. Release removes the file only if it still carries the holder's token.

import { randomBytes } from "node:crypto";
import { link, mkdir, open, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

export class ExistsError extends Error {}
export class LockTimeoutError extends Error {}

/** How long a caller waits for a busy record before giving up (the holder keeps its lock). */
export const LOCK_WAIT_MS = 30_000;

async function writeTemp(tmpDir: string, content: string): Promise<string> {
  await mkdir(tmpDir, { recursive: true });
  const tmp = join(tmpDir, `${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
  const fh = await open(tmp, "wx");
  try {
    await fh.writeFile(content, "utf8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  return tmp;
}

export async function replaceFile(path: string, content: string, tmpDir: string): Promise<void> {
  const tmp = await writeTemp(tmpDir, content);
  try {
    await mkdir(dirname(path), { recursive: true });
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

/** Create `path` only if it does not exist yet. Throws ExistsError otherwise. */
export async function createFile(path: string, content: string, tmpDir: string): Promise<void> {
  const tmp = await writeTemp(tmpDir, content);
  try {
    await mkdir(dirname(path), { recursive: true });
    await link(tmp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ExistsError(path);
    throw error;
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Create `path` with `content` unless it exists; never throws on EEXIST. */
export async function ensureFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, content, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface LockOwner {
  pid: number;
  host: string;
  token: string;
  at: string;
}

function parseOwner(text: string): LockOwner | null {
  try {
    const o = JSON.parse(text) as Partial<LockOwner>;
    if (typeof o.pid === "number" && typeof o.host === "string" && typeof o.token === "string") return { pid: o.pid, host: o.host, token: o.token, at: String(o.at ?? "") };
  } catch {
    // not ours
  }
  return null;
}

export async function readLockOwner(path: string): Promise<LockOwner | null | "missing"> {
  try {
    return parseOwner(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

/** alive: the process exists (EPERM = exists but belongs to another user); dead: ESRCH */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** "dead" only when the owner is on this host and its process is gone; anything unknown counts as held */
export function ownerState(owner: LockOwner | null): "alive" | "dead" | "unknown" {
  if (!owner) return "unknown";
  if (owner.host !== hostname()) return "unknown";
  return processAlive(owner.pid) ? "alive" : "dead";
}

/**
 * Remove a dead owner's lock. The file is moved aside first and checked, so a lock that someone
 * else took in the meantime is put back instead of deleted.
 */
async function reclaim(path: string, dead: LockOwner): Promise<void> {
  const again = await readLockOwner(path);
  if (again === "missing" || again === null || again.token !== dead.token) return;
  const aside = `${path}.${process.pid}-${randomBytes(4).toString("hex")}.reclaim`;
  try {
    await rename(path, aside);
  } catch {
    return;
  }
  const moved = await readLockOwner(aside);
  if (moved !== "missing" && moved !== null && moved.token === dead.token) {
    await rm(aside, { force: true });
    return;
  }
  // not the dead owner's file any more: put it back (fails only if a third process locked meanwhile)
  await link(aside, path).catch(() => undefined);
  await rm(aside, { force: true });
}

export async function withLock<T>(lockDir: string, name: string, fn: () => Promise<T>, opts: { waitMs?: number } = {}): Promise<T> {
  await mkdir(lockDir, { recursive: true });
  const path = join(lockDir, `${name}.lock`);
  const me: LockOwner = { pid: process.pid, host: hostname(), token: randomBytes(12).toString("hex"), at: new Date().toISOString() };
  const deadline = Date.now() + (opts.waitMs ?? LOCK_WAIT_MS);
  for (;;) {
    // the lock file appears with its owner already written (link of a complete temp file)
    const tmp = `${path}.${me.token}.tmp`;
    await writeFile(tmp, `${JSON.stringify(me)}\n`, { flag: "wx" });
    let acquired = false;
    try {
      await link(tmp, path);
      acquired = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      await rm(tmp, { force: true });
    }
    if (acquired) break;
    const owner = await readLockOwner(path);
    if (owner === "missing") continue; // released just now
    if (owner !== null && ownerState(owner) === "dead") {
      await reclaim(path, owner);
      continue;
    }
    if (Date.now() > deadline) {
      const who = owner ? `pid ${owner.pid} on ${owner.host} since ${owner.at}` : "an unreadable lock file";
      throw new LockTimeoutError(`record is busy: ${name} is locked by ${who} (${path})`);
    }
    await sleep(15 + Math.floor(Math.random() * 35));
  }
  try {
    return await fn();
  } finally {
    const owner = await readLockOwner(path).catch(() => null);
    if (owner !== "missing" && owner !== null && owner.token === me.token) await unlink(path).catch(() => undefined);
  }
}

/** Remove a lock whose owner is a gone process on this host. Returns what was found. */
export async function clearDeadLock(path: string): Promise<"missing" | "alive" | "dead" | "unknown"> {
  const owner = await readLockOwner(path);
  if (owner === "missing") return "missing";
  const state = ownerState(owner);
  if (state === "dead" && owner) await reclaim(path, owner);
  return state;
}
