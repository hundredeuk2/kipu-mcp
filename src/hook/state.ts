// Per-session state the hooks keep outside the ledger: when the session started (written by the session-start
// hook, the first time it sees the session) and which commits the Stop hook already brought up. It lives in the
// plugin's data folder (CLAUDE_PLUGIN_DATA) or a temp folder, never in the repository.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRODUCT_NAME } from "../name.ts";

export interface SessionState {
  started_at: string;
  reminded: string[];
}

const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** A session id that is safe as a file name, or null. */
export function sessionId(value: unknown): string | null {
  return typeof value === "string" && SESSION_ID.test(value) ? value : null;
}

export function hookStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_PLUGIN_DATA ? join(env.CLAUDE_PLUGIN_DATA, "sessions") : join(tmpdir(), `${PRODUCT_NAME}-hooks`);
}

export async function readSessionState(dir: string, session: string): Promise<SessionState | null> {
  try {
    const s = JSON.parse(await readFile(join(dir, `${session}.json`), "utf8")) as Partial<SessionState>;
    if (typeof s.started_at !== "string" || Number.isNaN(Date.parse(s.started_at))) return null;
    return { started_at: s.started_at, reminded: Array.isArray(s.reminded) ? s.reminded.filter((x) => typeof x === "string") : [] };
  } catch {
    return null;
  }
}

export async function writeSessionState(dir: string, session: string, state: SessionState): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${session}.json`), JSON.stringify(state));
}

/** Remember when a session started; a resumed or compacted session keeps its first start. */
export async function markSessionStart(dir: string, session: string, now: Date): Promise<void> {
  if (await readSessionState(dir, session)) return;
  await writeSessionState(dir, session, { started_at: now.toISOString(), reminded: [] });
}
