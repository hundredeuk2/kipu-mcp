// Read-only adapters for client session logs. The formats have no official guarantee, so every
// function answers "unavailable" instead of throwing when it cannot read something.
// Nothing here writes; callers store at most a short, masked quote (text.ts).
//
// Claude Code: <CLAUDE_CONFIG_DIR or ~/.claude>/projects/<encoded cwd>/<session>.jsonl
//   message id = the line's `uuid`; the session's project = the `cwd` recorded on its lines
// Codex:       <CODEX_HOME or ~/.codex>/sessions/**/rollout-*.jsonl
//   message id = `line:<n>` (1-based line in the rollout file; rollouts are append-only);
//   the session's project = `session_meta.payload.cwd`
//
// Only sessions whose recorded cwd belongs to the project count (scope.ts: the repository, its worktrees,
// configured session paths), for listing and for lookups by id alike. A session whose cwd cannot be read
// is left out and reported. Whether a session's person is a human (human_session_paths) is the caller's call:
// every message carries its session's cwd.

import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { pathForms, projectScope, type ProjectScope } from "./scope.ts";
import { normalizeForMatch } from "./text.ts";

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

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const scopeOf = (s: ProjectScope | string): ProjectScope => (typeof s === "string" ? projectScope(s) : s);

/** Find one message, but only in a session of this project (`root` alone means the repository at that path). */
export async function findMessage(env: LogEnv, client: LogClient, root: ProjectScope | string, session: string, message: string): Promise<Lookup> {
  if (!SAFE_ID.test(session) || !SAFE_ID.test(message)) return { status: "not_found" };
  try {
    const scope = scopeOf(root);
    return client === "claude-code" ? await claudeFind(env, scope, session, message) : await codexFind(env, scope, session, message);
  } catch (error) {
    return { status: "unavailable", reason: `could not read ${client} logs: ${(error as Error).message}` };
  }
}

/** Recent user messages from sessions of this project, newest first. */
export async function listUserMessages(env: LogEnv, client: LogClient, root: ProjectScope | string, opts: ListOptions = {}): Promise<Listing> {
  try {
    const scope = scopeOf(root);
    const found = client === "claude-code" ? await claudeList(env, scope, opts) : await codexList(env, scope, opts);
    if (found === null) return { status: "unavailable", reason: `no ${client} log directory` };
    const needle = opts.contains ? normalizeForMatch(opts.contains) : "";
    const filtered = needle ? found.messages.filter((m) => normalizeForMatch(m.text).includes(needle)) : found.messages;
    filtered.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const skipped = describeSkipped(found.skipped);
    if (filtered.length === 0 && skipped) return { status: "unavailable", reason: skipped };
    return { status: "ok", messages: filtered.slice(0, opts.limit ?? 10), ...(skipped ? { skipped } : {}) };
  } catch (error) {
    return { status: "unavailable", reason: `could not read ${client} logs: ${(error as Error).message}` };
  }
}

// ── shared ──

interface Skipped {
  unknownFormat: number;
  noCwd: number;
}

function describeSkipped(s: Skipped): string {
  const parts: string[] = [];
  if (s.unknownFormat) parts.push(`${s.unknownFormat} session file(s) in an unrecognized format`);
  if (s.noCwd) parts.push(`${s.noCwd} session file(s) whose project could not be determined`);
  return parts.join("; ");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function* jsonLines(path: string): AsyncGenerator<{ n: number; obj: Record<string, unknown> | null }> {
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  let n = 0;
  try {
    for await (const line of rl) {
      n++;
      if (line.trim() === "") continue;
      let obj: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(line);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
      } catch {
        obj = null; // a torn last line from a running session, or garbage
      }
      yield { n, obj };
    }
  } finally {
    rl.close();
  }
}

const rec = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function blocksText(content: unknown, types: string[]): { text: string; other: boolean } {
  if (typeof content === "string") return { text: content, other: false };
  if (!Array.isArray(content)) return { text: "", other: true };
  const parts: string[] = [];
  let other = false;
  for (const block of content) {
    const b = rec(block);
    if (b && types.includes(str(b.type))) parts.push(str(b.text));
    else other = true;
  }
  return { text: parts.join("\n"), other: other && parts.length === 0 };
}

// ── Claude Code ──

// Claude Code names a project folder after the cwd with every non-alphanumeric character replaced by "-".
// The name is lossy (repo/child and repo-child look alike), so it only narrows the search; the cwd decides.
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

const CLAUDE_GENERATED = /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|system-reminder|bash-input|bash-stdout|bash-stderr)>|^Caveat: /;
/** line types Claude Code writes besides messages; a file of only these is a normal session without messages */
const CLAUDE_META_TYPES = new Set(["summary", "system", "file-history-snapshot", "queue-operation", "attachment"]);

function claudeClassify(obj: Record<string, unknown>, session: string, cwd: string): LogMessage | null {
  const type = str(obj.type);
  if (type !== "user" && type !== "assistant") return null;
  const message = rec(obj.message);
  if (!message) return null;
  const id = str(obj.uuid);
  if (!id) return null;
  const at = str(obj.timestamp);
  if (type === "assistant") {
    return { client: "claude-code", session, message: id, role: "assistant", at, text: blocksText(message.content, ["text"]).text, cwd };
  }
  const { text, other } = blocksText(message.content, ["text"]);
  const human = str(message.role) === "user" && obj.isMeta !== true && obj.isSidechain !== true && !other && text.trim() !== "" && !CLAUDE_GENERATED.test(text);
  return { client: "claude-code", session, message: id, role: human ? "user" : "other", at, text, cwd };
}

interface ClaudeScan {
  cwd: string;
  messages: LogMessage[];
  /** parsed JSON lines exist, but none in a shape this adapter knows */
  unknownFormat: boolean;
}

async function claudeScan(path: string, session: string): Promise<ClaudeScan> {
  let parsed = 0;
  let garbage = 0;
  let typedMessages = 0;
  let meta = 0;
  let cwd = "";
  const messages: LogMessage[] = [];
  for await (const { obj } of jsonLines(path)) {
    if (!obj) {
      garbage++;
      continue;
    }
    parsed++;
    const type = str(obj.type);
    if (type === "user" || type === "assistant") typedMessages++;
    else if (CLAUDE_META_TYPES.has(type)) meta++;
    if (!cwd && str(obj.cwd)) cwd = str(obj.cwd);
    const msg = claudeClassify(obj, session, "");
    if (msg) messages.push(msg);
  }
  for (const m of messages) m.cwd = cwd; // the session's project is its first recorded cwd
  // one unparseable line can be the torn tail of a running session; several, with nothing parsed, cannot
  const unknownFormat = (parsed > 0 && messages.length === 0 && (typedMessages > 0 || meta === 0)) || (parsed === 0 && garbage >= 2);
  return { cwd, messages, unknownFormat };
}

async function claudeFind(env: LogEnv, scope: ProjectScope, session: string, message: string): Promise<Lookup> {
  const projects = join(env.claudeDir, "projects");
  if (!(await exists(projects))) return { status: "unavailable", reason: "no claude-code log directory" };
  for (const dir of await readdir(projects)) {
    const file = join(projects, dir, `${session}.jsonl`);
    if (!(await exists(file))) continue;
    const scan = await claudeScan(file, session);
    if (scan.unknownFormat) return { status: "unavailable", reason: "unrecognized claude-code log format" };
    if (!scan.cwd) return { status: "unavailable", reason: "the project of this claude-code session cannot be determined" };
    if (!scope.contains(scan.cwd)) return { status: "other_project" };
    const msg = scan.messages.find((m) => m.message === message);
    return msg ? { status: "found", msg } : { status: "not_found" };
  }
  return { status: "no_session" };
}

/** The first cwd a Claude session file records, reading at most its first lines. */
async function claudeFirstCwd(path: string): Promise<string> {
  let seen = 0;
  try {
    for await (const { obj } of jsonLines(path)) {
      if (obj && str(obj.cwd)) return str(obj.cwd);
      if (++seen >= 50) break;
    }
  } catch {
    // unreadable: not a candidate
  }
  return "";
}

async function claudeList(env: LogEnv, scope: ProjectScope, opts: ListOptions): Promise<{ messages: LogMessage[]; skipped: Skipped } | null> {
  const projects = join(env.claudeDir, "projects");
  if (!(await exists(projects))) return null;
  const prefixes = new Set<string>();
  for (const r of scope.roots) for (const p of pathForms(r)) prefixes.add(claudeProjectDirName(p));
  const files: Array<{ path: string; mtime: number }> = [];
  for (const dir of await readdir(projects)) {
    const full = join(projects, dir);
    const names = (await readdir(full).catch(() => [] as string[])).filter((n) => n.endsWith(".jsonl"));
    if (names.length === 0) continue;
    // The folder name only narrows (a superset; each session's cwd decides below). It is built from the cwd as
    // the client saw it, which can be an alias of the paths we know (/tmp vs /private/tmp), so a folder whose
    // name matches none of them is judged by the cwd one of its sessions recorded.
    if (![...prefixes].some((p) => dir === p || dir.startsWith(`${p}-`))) {
      const cwd = await claudeFirstCwd(join(full, names[0]!));
      if (!cwd || !scope.contains(cwd)) continue;
    }
    for (const name of names) {
      const st = await stat(join(full, name)).catch(() => null);
      if (st?.isFile()) files.push({ path: join(full, name), mtime: st.mtimeMs });
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const out: LogMessage[] = [];
  const skipped: Skipped = { unknownFormat: 0, noCwd: 0 };
  let sessions = 0;
  for (const f of files) {
    if (sessions >= (opts.maxSessions ?? 10)) break;
    const scan = await claudeScan(f.path, basename(f.path, ".jsonl"));
    if (scan.unknownFormat) {
      skipped.unknownFormat++;
      continue;
    }
    if (scan.messages.length === 0) continue; // empty or summary-only session
    if (!scan.cwd) {
      skipped.noCwd++;
      continue;
    }
    if (!scope.contains(scan.cwd)) continue; // a sibling such as repo-private
    if (opts.humanOnly && !scope.isHuman(scan.cwd)) continue;
    sessions++;
    out.push(...scan.messages.filter((m) => m.role === "user"));
  }
  return { messages: out, skipped };
}

// ── Codex ──

const CODEX_INJECTED = /^\s*(<environment_context>|<user_instructions>|<permissions|<user_shell_command>|<turn_aborted>|# AGENTS\.md instructions)/;
const CODEX_TYPES = new Set(["session_meta", "response_item", "event_msg", "turn_context", "compacted"]);

function codexClassify(obj: Record<string, unknown>, session: string, n: number, cwd: string): LogMessage | null {
  const payload = rec(obj.payload);
  if (!payload) return null;
  const at = str(obj.timestamp);
  const base = { client: "codex" as const, session, message: `line:${n}`, at, cwd };
  if (str(obj.type) === "event_msg" && str(payload.type) === "user_message") {
    const text = str(payload.message);
    return { ...base, role: text.trim() ? "user" : "other", text };
  }
  if (str(obj.type) === "response_item" && str(payload.type) === "message") {
    const role = str(payload.role);
    const { text } = blocksText(payload.content, ["input_text", "output_text", "text"]);
    if (role === "assistant") return { ...base, role: "assistant", text };
    if (role === "user") return { ...base, role: text.trim() && !CODEX_INJECTED.test(text) ? "user" : "other", text };
    return { ...base, role: "other", text };
  }
  return null;
}

async function codexRollouts(env: LogEnv): Promise<string[] | null> {
  const dir = join(env.codexDir, "sessions");
  if (!(await exists(dir))) return null;
  const names = (await readdir(dir, { recursive: true })) as string[];
  return names
    .filter((p) => /(^|[\\/])rollout-[^\\/]*\.jsonl$/.test(p))
    .map((p) => join(dir, p))
    .sort((a, b) => (basename(a) < basename(b) ? 1 : -1));
}

/** First parsed line: the session_meta, "unknown" for any other shape, null for an empty/torn file. */
async function codexMeta(file: string): Promise<{ id: string; cwd: string } | "unknown" | null> {
  let garbage = 0;
  for await (const { obj } of jsonLines(file)) {
    if (!obj) {
      if (++garbage >= 2) return "unknown";
      continue;
    }
    const payload = str(obj.type) === "session_meta" ? rec(obj.payload) : undefined;
    return payload ? { id: str(payload.id), cwd: str(payload.cwd) } : "unknown";
  }
  return null;
}

interface CodexScan {
  messages: LogMessage[];
  /** lines after session_meta exist, but none in a shape this adapter knows */
  unknownFormat: boolean;
}

async function codexScan(file: string, session: string, cwd: string): Promise<CodexScan> {
  const events: LogMessage[] = [];
  const items: LogMessage[] = [];
  const all: LogMessage[] = [];
  let knownLines = 0;
  let parsed = 0;
  for await (const { n, obj } of jsonLines(file)) {
    if (!obj) continue;
    parsed++;
    if (CODEX_TYPES.has(str(obj.type))) knownLines++;
    const msg = codexClassify(obj, session, n, cwd);
    if (!msg) continue;
    all.push(msg);
    if (msg.role === "user") (str(obj.type) === "event_msg" ? events : items).push(msg);
  }
  // event_msg user_message is what the person typed; response_item copies are the fallback
  const users = events.length > 0 ? events : items;
  return { messages: [...users, ...all.filter((m) => m.role !== "user")], unknownFormat: parsed > 1 && knownLines <= 1 };
}

async function codexFind(env: LogEnv, scope: ProjectScope, session: string, message: string): Promise<Lookup> {
  const files = await codexRollouts(env);
  if (files === null) return { status: "unavailable", reason: "no codex log directory" };
  const file = files.find((f) => basename(f).includes(session));
  if (!file) return { status: "no_session" };
  const meta = await codexMeta(file);
  if (meta === null || meta === "unknown") return { status: "unavailable", reason: "unrecognized codex rollout format" };
  if (!meta.cwd) return { status: "unavailable", reason: "the project of this codex session cannot be determined" };
  if (!scope.contains(meta.cwd)) return { status: "other_project" };
  if ((await codexScan(file, session, meta.cwd)).unknownFormat) return { status: "unavailable", reason: "unrecognized codex rollout format" };
  const m = /^line:(\d+)$/.exec(message);
  if (!m) return { status: "not_found" };
  const want = Number(m[1]);
  for await (const { n, obj } of jsonLines(file)) {
    if (n !== want) continue;
    const msg = obj && codexClassify(obj, session, n, meta.cwd);
    return { status: "found", msg: msg ?? { client: "codex", session, message, role: "other", at: "", text: "", cwd: meta.cwd } };
  }
  return { status: "not_found" };
}

async function codexList(env: LogEnv, scope: ProjectScope, opts: ListOptions): Promise<{ messages: LogMessage[]; skipped: Skipped } | null> {
  const files = await codexRollouts(env);
  if (files === null) return null;
  const out: LogMessage[] = [];
  const skipped: Skipped = { unknownFormat: 0, noCwd: 0 };
  let sessions = 0;
  for (const file of files.slice(0, 300)) {
    if (sessions >= (opts.maxSessions ?? 10)) break;
    const meta = await codexMeta(file);
    if (meta === null) continue; // empty or torn
    if (meta === "unknown") {
      skipped.unknownFormat++;
      continue;
    }
    if (!meta.cwd) {
      skipped.noCwd++;
      continue;
    }
    if (!scope.contains(meta.cwd)) continue;
    if (opts.humanOnly && !scope.isHuman(meta.cwd)) continue;
    sessions++;
    const scan = await codexScan(file, meta.id || basename(file, ".jsonl").slice(-36), meta.cwd);
    if (scan.unknownFormat) {
      skipped.unknownFormat++;
      continue;
    }
    out.push(...scan.messages.filter((m) => m.role === "user"));
  }
  return { messages: out, skipped };
}
