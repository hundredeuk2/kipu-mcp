// Codex: <CODEX_HOME or ~/.codex>/sessions/**/rollout-*.jsonl, and older ones compressed as rollout-*.jsonl.zst
//   message id = `line:<n>` (1-based line in the rollout file, the same after decompressing; rollouts are append-only);
//   the session's project = `session_meta.payload.cwd`
//   what the person typed = an `event_msg` item_completed UserMessage (Codex 0.146+), or an `event_msg` user_message
//   (earlier); `response_item` user messages are the model's copies plus injected context, the fallback
//   a session started by another agent (`session_meta.payload.source` such as {"subagent": …}) holds that agent's
//   prompt in its user messages, never the person's words: they are read as "other"

import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ProjectScope } from "../scope.ts";
import { LedgerWrites, type Wrote } from "./ledger-writes.ts";
import { SessionLogSource, type Compaction, type CompactionOptions, type ListOptions, type LogMessage, type Lookup, type Skipped } from "./session-log.ts";

const INJECTED = /^\s*(<environment_context>|<user_instructions>|<permissions|<user_shell_command>|<turn_aborted>|# AGENTS\.md instructions)/;
const TYPES = new Set(["session_meta", "response_item", "event_msg", "turn_context", "compacted"]);
/** session sources where a person types the prompt; a session with no source (older Codex) counts as one too */
const PERSON_SOURCES = new Set(["cli", "vscode", "exec"]);
const NEEDS_ZSTD = "compressed codex sessions need Node 22.15 or newer";

interface Meta {
  id: string;
  cwd: string;
  /** a person typed this session's prompts (not a subagent or another tool) */
  person: boolean;
}

export class CodexLogs extends SessionLogSource {
  readonly client = "codex" as const;
  readonly #dir: string;
  readonly #writes: LedgerWrites;

  constructor(codexDir: string, writes: LedgerWrites = new LedgerWrites()) {
    super();
    this.#dir = codexDir;
    this.#writes = writes;
  }

  protected async lookup(scope: ProjectScope, session: string, message: string): Promise<Lookup> {
    const files = await this.rollouts();
    if (files === null) return { status: "unavailable", reason: "no codex log directory" };
    const file = files.find((f) => basename(f).includes(session));
    if (!file) return { status: "no_session" };
    const meta = await this.meta(file);
    if (meta === "needs_zstd") return { status: "unavailable", reason: NEEDS_ZSTD };
    if (meta === null || meta === "unknown") return { status: "unavailable", reason: "unrecognized codex rollout format" };
    if (!meta.cwd) return { status: "unavailable", reason: "the project of this codex session cannot be determined" };
    if (!scope.contains(meta.cwd)) return { status: "other_project" };
    if ((await this.scan(file, session, meta)).unknownFormat) return { status: "unavailable", reason: "unrecognized codex rollout format" };
    const m = /^line:(\d+)$/.exec(message);
    if (!m) return { status: "not_found" };
    const want = Number(m[1]);
    for await (const { n, obj } of this.jsonLines(file)) {
      if (n !== want) continue;
      const msg = obj && this.classify(obj, session, n, meta);
      return { status: "found", msg: msg ?? { client: this.client, session, message, role: "other", at: "", text: "", cwd: meta.cwd } };
    }
    return { status: "not_found" };
  }

  protected async collect(scope: ProjectScope, opts: ListOptions): Promise<{ messages: LogMessage[]; skipped: Skipped } | null> {
    const files = await this.rollouts();
    if (files === null) return null;
    const out: LogMessage[] = [];
    const skipped: Skipped = { unknownFormat: 0, noCwd: 0, needsZstd: 0 };
    let sessions = 0;
    for (const file of files.slice(0, 300)) {
      if (sessions >= (opts.maxSessions ?? 10)) break;
      // one file that cannot be read (corrupt, gone since the listing) is counted, never the end of the listing
      try {
        const meta = await this.meta(file);
        if (meta === null) continue; // empty or torn
        if (meta === "needs_zstd") {
          skipped.needsZstd!++;
          continue;
        }
        if (meta === "unknown") {
          skipped.unknownFormat++;
          continue;
        }
        if (!meta.cwd) {
          skipped.noCwd++;
          continue;
        }
        if (!scope.contains(meta.cwd) || !meta.person) continue;
        if (opts.humanOnly && !scope.isHuman(meta.cwd)) continue;
        sessions++;
        const scan = await this.scan(file, meta.id || CodexLogs.stem(file).slice(-36), meta);
        if (scan.unknownFormat) {
          skipped.unknownFormat++;
          continue;
        }
        out.push(...scan.messages.filter((m) => m.role === "user"));
      } catch {
        skipped.unknownFormat++;
      }
    }
    return { messages: out, skipped };
  }

  /**
   * `compacted` lines (one per compaction; the same moment also has an event_msg ContextCompaction, not read twice), in a
   * person's sessions, with what the session wrote to this repository's ledger: completed ledger MCP calls (also those a
   * code-mode script made, which Codex records as McpToolCall items) and CLI commands that exited 0.
   */
  protected async gatherCompactions(scope: ProjectScope, opts: CompactionOptions): Promise<Compaction[] | null> {
    const files = await this.rollouts();
    if (files === null) return null;
    const out: Compaction[] = [];
    // every rollout changed since then, however many others exist: a cap here would drop an old session's new marks
    for (const file of files) {
      try {
        if (opts.since && (await stat(file)).mtimeMs < opts.since.getTime()) continue;
        const meta = await this.meta(file);
        if (meta === null || meta === "needs_zstd" || meta === "unknown" || !meta.cwd) continue;
        if (!scope.contains(meta.cwd) || !meta.person || (opts.humanOnly && !scope.isHuman(meta.cwd))) continue;
        const session = meta.id || CodexLogs.stem(file).slice(-36);
        const wrote: Wrote = { works: [], decisions: [] };
        const marks: Compaction[] = [];
        const keep = (line: string) => /"type": ?"compacted"/.test(line) || ((line.includes('"McpToolCall"') || line.includes('"CommandExecution"')) && this.#writes.mayHold(line));
        for await (const { obj } of this.jsonLines(file, keep)) {
          if (!obj) continue;
          if (this.str(obj.type) === "compacted") {
            marks.push({ client: this.client, session, at: this.str(obj.timestamp), trigger: null, tokens_before: null, tokens_after: null, wrote });
            continue;
          }
          const payload = this.rec(obj.payload);
          const item = this.str(obj.type) === "event_msg" && this.str(payload?.type) === "item_completed" ? this.rec(payload?.item) : undefined;
          if (!item || this.str(item.status) !== "completed") continue;
          if (this.str(item.type) === "McpToolCall") {
            const result = this.rec(item.result);
            if (item.error || result?.isError === true) continue; // the tool refused: nothing was written
            this.#writes.tool(this.str(item.tool), this.rec(item.arguments), this.blocksText(result?.content, ["text"]).text, wrote);
          } else if (this.str(item.type) === "CommandExecution" && item.exit_code === 0) {
            // a shell command runs as [shell, "-c" | "-lc", script]; the script is what to read
            const argv = Array.isArray(item.command) ? item.command.map((w) => this.str(w)) : [this.str(item.command)];
            const script = argv.length >= 3 && /^-l?c$/.test(argv[argv.length - 2]!) ? argv[argv.length - 1]! : argv.join(" ");
            this.#writes.shell(script, this.str(item.cwd) || meta.cwd, scope.inRepository, this.str(item.aggregated_output), wrote);
          }
        }
        out.push(...marks);
      } catch {
        // one unreadable rollout leaves out its marks, not the others
      }
    }
    return out;
  }

  private classify(obj: Record<string, unknown>, session: string, n: number, meta: Meta): LogMessage | null {
    const msg = this.read(obj, session, n, meta.cwd);
    // another agent's prompt in a session it started is not the person's
    return msg && msg.role === "user" && !meta.person ? { ...msg, role: "other" } : msg;
  }

  private read(obj: Record<string, unknown>, session: string, n: number, cwd: string): LogMessage | null {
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
    const files = names.filter((p) => /(^|[\\/])rollout-[^\\/]*\.jsonl(\.zst)?$/.test(p)).map((p) => join(dir, p));
    // a rollout kept both ways is read once, from the plain file
    const plain = new Set(files.filter((f) => !f.endsWith(".zst")));
    return files.filter((f) => !f.endsWith(".zst") || !plain.has(f.slice(0, -4))).sort((a, b) => (CodexLogs.stem(a) < CodexLogs.stem(b) ? 1 : -1));
  }

  /** a rollout's file name without .jsonl / .jsonl.zst, so both kinds sort by time together */
  private static stem(file: string): string {
    return basename(file).replace(/\.jsonl(\.zst)?$/, "");
  }

  /**
   * First parsed line: the session_meta; "unknown" for any other shape or a file that cannot be read, null for an
   * empty/torn file, "needs_zstd" for a compressed file this Node cannot open.
   */
  private async meta(file: string): Promise<Meta | "unknown" | "needs_zstd" | null> {
    if (file.endsWith(".zst") && !this.readsZstd) return "needs_zstd";
    let garbage = 0;
    try {
      for await (const { obj } of this.jsonLines(file)) {
        if (!obj) {
          if (++garbage >= 2) return "unknown";
          continue;
        }
        const payload = this.str(obj.type) === "session_meta" ? this.rec(obj.payload) : undefined;
        if (!payload) return "unknown";
        const source = payload.source;
        const person = source === undefined || (typeof source === "string" && PERSON_SOURCES.has(source));
        return { id: this.str(payload.id), cwd: this.str(payload.cwd), person };
      }
    } catch {
      return "unknown"; // corrupt compressed data, or gone since the listing
    }
    return null;
  }

  private async scan(file: string, session: string, meta: Meta): Promise<{ messages: LogMessage[]; unknownFormat: boolean }> {
    const events: LogMessage[] = [];
    const items: LogMessage[] = [];
    const all: LogMessage[] = [];
    let knownLines = 0;
    let parsed = 0;
    for await (const { n, obj } of this.jsonLines(file)) {
      if (!obj) continue;
      parsed++;
      if (TYPES.has(this.str(obj.type))) knownLines++;
      const msg = this.classify(obj, session, n, meta);
      if (!msg) continue;
      all.push(msg);
      if (msg.role === "user") (this.str(obj.type) === "event_msg" ? events : items).push(msg);
    }
    // event_msg user_message is what the person typed; response_item copies are the fallback
    const users = events.length > 0 ? events : items;
    return { messages: [...users, ...all.filter((m) => m.role !== "user")], unknownFormat: parsed > 1 && knownLines <= 1 };
  }
}
