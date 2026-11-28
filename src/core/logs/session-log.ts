// Read-only access to one AI client's session logs. The formats have no official guarantee, so a source answers
// "unavailable" instead of throwing when it cannot read something. Nothing here writes; callers store at most a
// short, masked quote (text.ts).
//
// Only sessions whose recorded cwd belongs to the project count (scope.ts: the repository, its worktrees,
// configured session paths), for listing and for lookups by id alike. A session whose cwd cannot be read is left
// out and reported. Whether a session's person is a human (human_session_paths) is the caller's call: every
// message carries its session's cwd.
//
// SessionLogSource holds the steps every client shares (id checks, errors as "unavailable", filtering, newest
// first); a subclass only knows where its files are and what a line means.

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Transform } from "node:stream";
import * as zlib from "node:zlib";
import { CLI_NAME } from "../../name.ts";
import { projectScope, type ProjectScope } from "../scope.ts";
import { normalizeForMatch } from "../text.ts";

export type LogClient = "claude-code" | "codex";
export const LOG_CLIENTS: readonly LogClient[] = ["claude-code", "codex"];

export interface LogEnv {
  claudeDir: string;
  codexDir: string;
}

export function logEnvFrom(env: NodeJS.ProcessEnv = process.env): LogEnv {
  return {
    claudeDir: env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
    codexDir: env.CODEX_HOME || join(homedir(), ".codex"),
  };
}

export interface LogMessage {
  client: LogClient;
  session: string;
  message: string;
  role: "user" | "assistant" | "other";
  at: string;
  text: string;
  /** the session's recorded working directory */
  cwd: string;
}

export type Lookup =
  | { status: "found"; msg: LogMessage }
  | { status: "not_found" }
  /** no session file with that id (never existed, or the client has pruned it) */
  | { status: "no_session" }
  | { status: "other_project" }
  | { status: "unavailable"; reason: string };

/** `skipped` names session files that were left out because they could not be understood */
export type Listing = { status: "ok"; messages: LogMessage[]; skipped?: string } | { status: "unavailable"; reason: string };

export interface ListOptions {
  contains?: string;
  limit?: number;
  maxSessions?: number;
  /** only sessions the scope counts as a person's (human_session_paths) */
  humanOnly?: boolean;
}

/** A point where the client compacted a session's context: what the agent knew before it is now a summary. */
export interface Compaction {
  client: LogClient;
  session: string;
  at: string;
  /** "auto": the client did it to free context; "manual": someone asked (/compact); null when the log does not say */
  trigger: "auto" | "manual" | null;
  tokens_before: number | null;
  tokens_after: number | null;
  /** what the compacted session wrote through the ledger (its tools or CLI): the works whose lanes the mark crosses */
  wrote: { works: string[]; decisions: string[] };
}

/** the ledger's writing tools, by MCP tool name (the client adds its own prefix, e.g. mcp__<server>__) */
export const WRITE_TOOLS = ["set_work_context", "record_decision", "supersede_decision"] as const;

export interface CompactionOptions {
  /** only sessions changed since then */
  since?: Date;
  /** only sessions the scope counts as a person's (human_session_paths) */
  humanOnly?: boolean;
}

/** Session files a listing left out, by why. */
export interface Skipped {
  unknownFormat: number;
  noCwd: number;
  /** compressed session files this Node cannot read */
  needsZstd?: number;
}

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
/** a write through the CLI, by its command name or its entry file */
const CLI_WRITE = new RegExp(`(?:\\b${CLI_NAME}|/cli/main\\.js)\\s+(work\\s+set|decide|supersede)\\b([^\\n;&|]*)`, "g");

export abstract class SessionLogSource {
  abstract readonly client: LogClient;

  /** Look one message up in this client's logs; the scope is already resolved and the ids are safe. */
  protected abstract lookup(scope: ProjectScope, session: string, message: string): Promise<Lookup>;
  /** This project's user messages in any order, or null when the client has no log folder. */
  protected abstract collect(scope: ProjectScope, opts: ListOptions): Promise<{ messages: LogMessage[]; skipped: Skipped } | null>;
  /** This project's compactions in any order, or null when the client has no log folder. */
  protected abstract gatherCompactions(scope: ProjectScope, opts: CompactionOptions): Promise<Compaction[] | null>;

  /** Find one message, but only in a session of this project (a path alone means the repository there). */
  async find(scope: ProjectScope | string, session: string, message: string): Promise<Lookup> {
    if (!SAFE_ID.test(session) || !SAFE_ID.test(message)) return { status: "not_found" };
    try {
      return await this.lookup(SessionLogSource.scopeOf(scope), session, message);
    } catch (error) {
      return { status: "unavailable", reason: `could not read ${this.client} logs: ${(error as Error).message}` };
    }
  }

  /** Recent user messages from sessions of this project, newest first. */
  async list(scope: ProjectScope | string, opts: ListOptions = {}): Promise<Listing> {
    try {
      const found = await this.collect(SessionLogSource.scopeOf(scope), opts);
      if (found === null) return { status: "unavailable", reason: `no ${this.client} log directory` };
      const needle = opts.contains ? normalizeForMatch(opts.contains) : "";
      const filtered = needle ? found.messages.filter((m) => normalizeForMatch(m.text).includes(needle)) : found.messages;
      filtered.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
      const skipped = SessionLogSource.describe(found.skipped);
      if (filtered.length === 0 && skipped) return { status: "unavailable", reason: skipped };
      return { status: "ok", messages: filtered.slice(0, opts.limit ?? 10), ...(skipped ? { skipped } : {}) };
    } catch (error) {
      return { status: "unavailable", reason: `could not read ${this.client} logs: ${(error as Error).message}` };
    }
  }

  /** Where sessions of this project were compacted, oldest first; empty when the logs cannot be read. */
  async compactions(scope: ProjectScope | string, opts: CompactionOptions = {}): Promise<Compaction[]> {
    try {
      const found = (await this.gatherCompactions(SessionLogSource.scopeOf(scope), opts)) ?? [];
      return found.filter((c) => Number.isFinite(Date.parse(c.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    } catch {
      return []; // a map without compaction marks, never a map that fails
    }
  }

  // ── what every format reader needs ──

  /** A count a log states: a non-negative integer, else null. */
  protected tokenCount(v: unknown): number | null {
    return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
  }

  /** What one ledger write names: the work (set_work_context, record_decision) or the decision it replaces (supersede_decision). */
  protected noteWrite(tool: string, args: Record<string, unknown> | undefined, into: Compaction["wrote"]): void {
    const name = WRITE_TOOLS.find((t) => tool === t || tool.endsWith(`__${t}`));
    if (!name || !args) return;
    const id = this.str(name === "supersede_decision" ? args.old_id : args.work_id);
    if (id) (name === "supersede_decision" ? into.decisions : into.works).push(id);
  }

  /** The ledger CLI's writes in a shell command (`<cli> work set --id X`, `decide --work X`, `supersede --old D`). */
  protected noteCliWrites(command: string, into: Compaction["wrote"]): void {
    for (const m of command.matchAll(CLI_WRITE)) {
      const flag = m[1] === "decide" ? "work" : m[1] === "supersede" ? "old" : "id";
      const value = new RegExp(`--${flag}[ =](?:"([^"]+)"|'([^']+)'|(\\S+))`).exec(m[2] ?? "");
      const id = value?.[1] ?? value?.[2] ?? value?.[3];
      if (id) (m[1] === "supersede" ? into.decisions : into.works).push(id);
    }
  }

  private static scopeOf(s: ProjectScope | string): ProjectScope {
    return typeof s === "string" ? projectScope(s) : s;
  }

  private static describe(s: Skipped): string {
    const parts: string[] = [];
    if (s.unknownFormat) parts.push(`${s.unknownFormat} session file(s) in an unrecognized format`);
    if (s.noCwd) parts.push(`${s.noCwd} session file(s) whose project could not be determined`);
    if (s.needsZstd) parts.push(`${s.needsZstd} compressed session file(s) need Node 22.15 or newer`);
    return parts.join("; ");
  }

  protected async exists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  }

  /** Whether this Node can read zstd-compressed logs (`.jsonl.zst`; zlib has zstd from Node 22.15 / 23.8). */
  protected get readsZstd(): boolean {
    return typeof (zlib as { createZstdDecompress?: unknown }).createZstdDecompress === "function";
  }

  /**
   * Each line of a JSONL file (plain, or zstd-compressed when the name ends in .zst), numbered from 1; null for a
   * line that is not a JSON object (a torn tail, garbage). `keep` skips lines without parsing them.
   */
  protected async *jsonLines(path: string, keep?: (line: string) => boolean): AsyncGenerator<{ n: number; obj: Record<string, unknown> | null }> {
    const file = createReadStream(path);
    const unzip = path.endsWith(".zst") ? (zlib as unknown as { createZstdDecompress(): Transform }).createZstdDecompress() : null;
    // readline's iterator throws its input's error; pipe() does not pass the file's error on to the decompressor,
    // so hand it over, or an unreadable file would be an uncaught error that ends the process
    if (unzip) file.on("error", (e) => unzip.destroy(e));
    const input: Readable = unzip ? file.pipe(unzip) : file;
    input.setEncoding("utf8");
    const rl = createInterface({ input, crlfDelay: Infinity });
    let n = 0;
    try {
      for await (const line of rl) {
        n++;
        if (line.trim() === "") continue;
        if (keep && !keep(line)) continue; // a cheap text test before parsing, for scans that want a few lines
        let obj: Record<string, unknown> | null = null;
        try {
          const parsed: unknown = JSON.parse(line);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
        } catch {
          obj = null;
        }
        yield { n, obj };
      }
    } finally {
      rl.close();
      file.destroy();
      unzip?.destroy();
    }
  }

  protected rec(v: unknown): Record<string, unknown> | undefined {
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  }

  protected str(v: unknown): string {
    return typeof v === "string" ? v : "";
  }

  /** The text of a message's content blocks of the given types; `other` when it holds only other blocks. */
  protected blocksText(content: unknown, types: string[]): { text: string; other: boolean } {
    if (typeof content === "string") return { text: content, other: false };
    if (!Array.isArray(content)) return { text: "", other: true };
    const parts: string[] = [];
    let other = false;
    for (const block of content) {
      const b = this.rec(block);
      if (b && types.includes(this.str(b.type))) parts.push(this.str(b.text));
      else other = true;
    }
    return { text: parts.join("\n"), other: other && parts.length === 0 };
  }
}
