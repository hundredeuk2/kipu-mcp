// Codex: <CODEX_HOME or ~/.codex>/sessions/**/rollout-*.jsonl, and older ones compressed as rollout-*.jsonl.zst
//   message id = `line:<n>` (1-based line in the rollout file, the same after decompressing; rollouts are append-only);
//   the session's project = `session_meta.payload.cwd`
//   what the person typed = an `event_msg` item_completed UserMessage (Codex 0.146+), or an `event_msg` user_message
//   (earlier); `response_item` user messages are the model's copies plus injected context, the fallback

import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ProjectScope } from "../scope.ts";
import { SessionLogSource, type ListOptions, type LogMessage, type Lookup, type Skipped } from "./session-log.ts";

const INJECTED = /^\s*(<environment_context>|<user_instructions>|<permissions|<user_shell_command>|<turn_aborted>|# AGENTS\.md instructions)/;
const TYPES = new Set(["session_meta", "response_item", "event_msg", "turn_context", "compacted"]);

export class CodexLogs extends SessionLogSource {
  readonly client = "codex" as const;
  readonly #dir: string;

  constructor(codexDir: string) {
    super();
    this.#dir = codexDir;
  }

  protected async lookup(scope: ProjectScope, session: string, message: string): Promise<Lookup> {
    const files = await this.rollouts();
    if (files === null) return { status: "unavailable", reason: "no codex log directory" };
    const file = files.find((f) => basename(f).includes(session));
    if (!file) return { status: "no_session" };
    const meta = await this.meta(file);
    if (meta === null || meta === "unknown") return { status: "unavailable", reason: "unrecognized codex rollout format" };
    if (!meta.cwd) return { status: "unavailable", reason: "the project of this codex session cannot be determined" };
    if (!scope.contains(meta.cwd)) return { status: "other_project" };
    if ((await this.scan(file, session, meta.cwd)).unknownFormat) return { status: "unavailable", reason: "unrecognized codex rollout format" };
    const m = /^line:(\d+)$/.exec(message);
    if (!m) return { status: "not_found" };
    const want = Number(m[1]);
    for await (const { n, obj } of this.jsonLines(file)) {
      if (n !== want) continue;
      const msg = obj && this.classify(obj, session, n, meta.cwd);
      return { status: "found", msg: msg ?? { client: this.client, session, message, role: "other", at: "", text: "", cwd: meta.cwd } };
    }
    return { status: "not_found" };
  }

  protected async collect(scope: ProjectScope, opts: ListOptions): Promise<{ messages: LogMessage[]; skipped: Skipped } | null> {
    const files = await this.rollouts();
    if (files === null) return null;
    const out: LogMessage[] = [];
    const skipped: Skipped = { unknownFormat: 0, noCwd: 0 };
    let sessions = 0;
    for (const file of files.slice(0, 300)) {
      if (sessions >= (opts.maxSessions ?? 10)) break;
      const meta = await this.meta(file);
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
      const scan = await this.scan(file, meta.id || CodexLogs.stem(file).slice(-36), meta.cwd);
      if (scan.unknownFormat) {
        skipped.unknownFormat++;
        continue;
      }
      out.push(...scan.messages.filter((m) => m.role === "user"));
    }
    return { messages: out, skipped };
  }

  private classify(obj: Record<string, unknown>, session: string, n: number, cwd: string): LogMessage | null {
    const payload = this.rec(obj.payload);
    if (!payload) return null;
    const at = this.str(obj.timestamp);
    const base = { client: this.client, session, message: `line:${n}`, at, cwd };
    if (this.str(obj.type) === "event_msg" && this.str(payload.type) === "user_message") {
      const text = this.str(payload.message);
      return { ...base, role: text.trim() ? "user" : "other", text };
    }
    const item = this.str(obj.type) === "event_msg" && this.str(payload.type) === "item_completed" ? this.rec(payload.item) : undefined;
    if (item && this.str(item.type) === "UserMessage") {
      const { text } = this.blocksText(item.content, ["text"]);
      return { ...base, role: text.trim() ? "user" : "other", text };
    }
    if (item && this.str(item.type) === "AgentMessage") return { ...base, role: "assistant", text: this.blocksText(item.content, ["text"]).text };
    if (this.str(obj.type) === "response_item" && this.str(payload.type) === "message") {
      const role = this.str(payload.role);
      const { text } = this.blocksText(payload.content, ["input_text", "output_text", "text"]);
      if (role === "assistant") return { ...base, role: "assistant", text };
      if (role === "user") return { ...base, role: text.trim() && !INJECTED.test(text) ? "user" : "other", text };
      return { ...base, role: "other", text };
    }
    return null;
  }

  private async rollouts(): Promise<string[] | null> {
    const dir = join(this.#dir, "sessions");
    if (!(await this.exists(dir))) return null;
    const names = (await readdir(dir, { recursive: true })) as string[];
    const pattern = SessionLogSource.readsZstd ? /(^|[\\/])rollout-[^\\/]*\.jsonl(\.zst)?$/ : /(^|[\\/])rollout-[^\\/]*\.jsonl$/;
    const files = names.filter((p) => pattern.test(p)).map((p) => join(dir, p));
    // a rollout kept both ways is read once, from the plain file
    const plain = new Set(files.filter((f) => !f.endsWith(".zst")));
    return files.filter((f) => !f.endsWith(".zst") || !plain.has(f.slice(0, -4))).sort((a, b) => (CodexLogs.stem(a) < CodexLogs.stem(b) ? 1 : -1));
  }

  /** a rollout's file name without .jsonl / .jsonl.zst, so both kinds sort by time together */
  private static stem(file: string): string {
    return basename(file).replace(/\.jsonl(\.zst)?$/, "");
  }

  /** First parsed line: the session_meta, "unknown" for any other shape, null for an empty/torn file. */
  private async meta(file: string): Promise<{ id: string; cwd: string } | "unknown" | null> {
    let garbage = 0;
    for await (const { obj } of this.jsonLines(file)) {
      if (!obj) {
        if (++garbage >= 2) return "unknown";
        continue;
      }
      const payload = this.str(obj.type) === "session_meta" ? this.rec(obj.payload) : undefined;
      return payload ? { id: this.str(payload.id), cwd: this.str(payload.cwd) } : "unknown";
    }
    return null;
  }

  private async scan(file: string, session: string, cwd: string): Promise<{ messages: LogMessage[]; unknownFormat: boolean }> {
    const events: LogMessage[] = [];
    const items: LogMessage[] = [];
    const all: LogMessage[] = [];
    let knownLines = 0;
    let parsed = 0;
    for await (const { n, obj } of this.jsonLines(file)) {
      if (!obj) continue;
      parsed++;
      if (TYPES.has(this.str(obj.type))) knownLines++;
      const msg = this.classify(obj, session, n, cwd);
      if (!msg) continue;
      all.push(msg);
      if (msg.role === "user") (this.str(obj.type) === "event_msg" ? events : items).push(msg);
    }
    // event_msg user_message is what the person typed; response_item copies are the fallback
    const users = events.length > 0 ? events : items;
    return { messages: [...users, ...all.filter((m) => m.role !== "user")], unknownFormat: parsed > 1 && knownLines <= 1 };
  }
}
