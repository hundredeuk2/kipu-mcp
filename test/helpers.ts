// Test worlds: a temporary repository plus synthetic Claude Code / Codex log folders.
// Tests never read the real home folder: every Ledger gets explicit log folders.

import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ClaudeCodeLogs } from "../src/core/logs/claude-code.ts";
import type { LogEnv } from "../src/core/logs/session-log.ts";

export const PKG_DIR = fileURLToPath(new URL("..", import.meta.url));
export const FIXTURES = join(PKG_DIR, "test", "fixtures");
export const CLAUDE_SESSION = "11111111-aaaa-4bbb-8ccc-000000000001";
export const CODEX_SESSION = "22222222-bbbb-4ccc-8ddd-000000000002";

export interface World {
  base: string;
  root: string;
  logs: LogEnv;
  /** environment for child processes: logs point at fixtures, HOME at an empty folder */
  env: Record<string, string>;
}

async function install(src: string, dest: string, root: string) {
  const text = (await readFile(join(FIXTURES, src), "utf8")).replaceAll("__ROOT__", root);
  await writeFile(dest, text);
}

export async function makeWorld(opts: { logs?: boolean } = {}): Promise<World> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "kipu-test-")));
  const root = join(base, "repo");
  await mkdir(join(root, ".git"), { recursive: true });
  const logs: LogEnv = { claudeDir: join(base, "claude"), codexDir: join(base, "codex") };
  if (opts.logs !== false) {
    const project = join(logs.claudeDir, "projects", ClaudeCodeLogs.projectDirName(root));
    await mkdir(project, { recursive: true });
    await install("claude-session.jsonl", join(project, `${CLAUDE_SESSION}.jsonl`), root);
    const day = join(logs.codexDir, "sessions", "2026", "11", "21");
    await mkdir(day, { recursive: true });
    for (const name of [
      `rollout-2026-11-21T09-00-00-${CODEX_SESSION}.jsonl`,
      "rollout-2026-11-22T09-00-00-33333333-cccc-4ddd-8eee-000000000003.jsonl",
    ]) {
      await install(name, join(day, name), root);
    }
  }
  const home = join(base, "home");
  await mkdir(home, { recursive: true });
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    CLAUDE_CONFIG_DIR: logs.claudeDir,
    CODEX_HOME: logs.codexDir,
  };
  return { base, root, logs, env };
}
