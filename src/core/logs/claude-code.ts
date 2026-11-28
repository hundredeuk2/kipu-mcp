// Claude Code: <CLAUDE_CONFIG_DIR or ~/.claude>/projects/<encoded cwd>/<session>.jsonl
//   message id = the line's `uuid`; the session's project = the first `cwd` recorded on its lines

import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathForms, type ProjectScope } from "../scope.ts";
import { LedgerWrites, type Wrote } from "./ledger-writes.ts";
import { SessionLogSource, type Compaction, type CompactionOptions, type ListOptions, type LogMessage, type Lookup, type Skipped } from "./session-log.ts";

// user-role lines the client writes itself: command echoes, reminders, background task results, peer agents, hook feedback
const GENERATED = /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|bash-input|bash-stdout|bash-stderr|task-notification|teammate-message)[\s>]|^Caveat: |^Stop hook feedback:|^\[Request interrupted by user/;
/** line types Claude Code writes besides messages; a file of only these is a normal session without messages */
const META_TYPES = new Set(["summary", "system", "file-history-snapshot", "queue-operation", "attachment"]);

interface Scan {
  cwd: string;
  messages: LogMessage[];
  /** parsed JSON lines exist, but none in a shape this reader knows */
  unknownFormat: boolean;
}

export class ClaudeCodeLogs extends SessionLogSource {
  readonly client = "claude-code" as const;
  readonly #dir: string;
  readonly #writes: LedgerWrites;

  constructor(claudeDir: string, writes: LedgerWrites = new LedgerWrites()) {
    super();
    this.#dir = claudeDir;
    this.#writes = writes;
  }

  /**
   * Claude Code names a project folder after the cwd with every non-alphanumeric character replaced by "-".
   * The name is lossy (repo/child and repo-child look alike), so it only narrows the search; the cwd decides.
   */
  static projectDirName(cwd: string): string {
    return cwd.replace(/[^A-Za-z0-9]/g, "-");
  }

  private get projects(): string {
    return join(this.#dir, "projects");
  }

  protected async lookup(scope: ProjectScope, session: string, message: string): Promise<Lookup> {
    if (!(await this.exists(this.projects))) return { status: "unavailable", reason: "no claude-code log directory" };
    for (const dir of await readdir(this.projects)) {
      const file = join(this.projects, dir, `${session}.jsonl`);
      if (!(await this.exists(file))) continue;
      const scan = await this.scan(file, session);
      if (scan.unknownFormat) return { status: "unavailable", reason: "unrecognized claude-code log format" };
      if (!scan.cwd) return { status: "unavailable", reason: "the project of this claude-code session cannot be determined" };
      if (!scope.contains(scan.cwd)) return { status: "other_project" };
      const msg = scan.messages.find((m) => m.message === message);
      return msg ? { status: "found", msg } : { status: "not_found" };
    }
    return { status: "no_session" };
  }

  protected async collect(scope: ProjectScope, opts: ListOptions): Promise<{ messages: LogMessage[]; skipped: Skipped } | null> {
    const files = await this.sessionFiles(scope);
    if (files === null) return null;
    const out: LogMessage[] = [];
    const skipped: Skipped = { unknownFormat: 0, noCwd: 0 };
    let sessions = 0;
    for (const f of files) {
      if (sessions >= (opts.maxSessions ?? 10)) break;
      const scan = await this.scan(f.path, basename(f.path, ".jsonl"));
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

  /**
   * `compact_boundary` system lines (when, why, the context size before and after), with what the session wrote to
   * this repository's ledger: its ledger tool calls and CLI commands, counted once their tool_result came back
   * without an error.
   */
  protected async gatherCompactions(scope: ProjectScope, opts: CompactionOptions): Promise<Compaction[] | null> {
    const files = await this.sessionFiles(scope);
    if (files === null) return null;
    const out: Compaction[] = [];
    for (const f of files) {
      if (opts.since && f.mtime < opts.since.getTime()) break; // newest first: the rest are older
      // one file that cannot be read loses its own marks, not the other sessions'
      try {
        const cwd = await this.firstCwd(f.path);
        if (!cwd || !scope.contains(cwd) || (opts.humanOnly && !scope.isHuman(cwd))) continue;
        const session = basename(f.path, ".jsonl");
        const wrote: Wrote = { works: [], decisions: [] };
        const marks: Compaction[] = [];
        /** calls that may write, by tool_use id, until their result says whether they succeeded */
        const pending = new Map<string, { name: string; input: Record<string, unknown> | undefined; cwd: string }>();
        // a text test first: boundaries, calls that may write, and the results of those calls are the only lines parsed
        const keep = (line: string) =>
          line.includes('"compact_boundary"') ||
          (line.includes('"tool_use"') && this.#writes.mayHold(line)) ||
          (line.includes('"tool_result"') && [...pending.keys()].some((id) => line.includes(id)));
        for await (const { obj } of this.jsonLines(f.path, keep)) {
          if (!obj || obj.isSidechain === true) continue; // a subagent's own context, not this session's
          if (this.str(obj.type) === "system" && this.str(obj.subtype) === "compact_boundary") {
            const meta = this.rec(obj.compactMetadata) ?? {};
            const trigger = this.str(meta.trigger);
            marks.push({ client: this.client, session, at: this.str(obj.timestamp), trigger: trigger === "auto" || trigger === "manual" ? trigger : null, tokens_before: this.tokenCount(meta.preTokens), tokens_after: this.tokenCount(meta.postTokens), wrote });
            continue;
          }
          const content = this.rec(obj.message)?.content;
          for (const block of Array.isArray(content) ? content : []) {
            const b = this.rec(block);
            if (!b) continue;
            if (this.str(obj.type) === "assistant" && this.str(b.type) === "tool_use") {
              const name = this.str(b.name);
              // the shell's directory when the command ran (it follows `cd`), else where the session started
              const id = this.str(b.id);
              if (id && (name === "Bash" || this.#writes.isWriteTool(name))) pending.set(id, { name, input: this.rec(b.input), cwd: this.str(obj.cwd) || cwd });
            } else if (this.str(obj.type) === "user" && this.str(b.type) === "tool_result") {
              const call = pending.get(this.str(b.tool_use_id));
              if (!call) continue;
              pending.delete(this.str(b.tool_use_id));
              if (b.is_error === true) continue; // refused or failed: nothing was written
              const result = typeof b.content === "string" ? b.content : this.blocksText(b.content, ["text"]).text;
              if (call.name === "Bash") this.#writes.shell(this.str(call.input?.command), call.cwd, scope.inRepository, result, wrote);
              else this.#writes.tool(call.name, call.input, result, wrote);
            }
          }
        }
        out.push(...marks);
      } catch {
        // unreadable or gone since the listing
      }
    }
    return out;
  }

  /** This project's session files, newest first; null when there is no log folder. */
  private async sessionFiles(scope: ProjectScope): Promise<Array<{ path: string; mtime: number }> | null> {
    if (!(await this.exists(this.projects))) return null;
    const prefixes = new Set<string>();
    for (const r of scope.roots) for (const p of pathForms(r)) prefixes.add(ClaudeCodeLogs.projectDirName(p));
    const files: Array<{ path: string; mtime: number }> = [];
    for (const dir of await readdir(this.projects)) {
      const full = join(this.projects, dir);
      const names = (await readdir(full).catch(() => [] as string[])).filter((n) => n.endsWith(".jsonl"));
      if (names.length === 0) continue;
      // The folder name only narrows (a superset; each session's cwd decides below). It is built from the cwd as
      // the client saw it, which can be an alias of the paths we know (/tmp vs /private/tmp), so a folder whose
      // name matches none of them is judged by the cwd one of its sessions recorded.
      if (![...prefixes].some((p) => dir === p || dir.startsWith(`${p}-`))) {
        const cwd = await this.firstCwd(join(full, names[0]!));
        if (!cwd || !scope.contains(cwd)) continue;
      }
      for (const name of names) {
        const st = await stat(join(full, name)).catch(() => null);
        if (st?.isFile()) files.push({ path: join(full, name), mtime: st.mtimeMs });
      }
    }
    return files.sort((a, b) => b.mtime - a.mtime);
  }

  private classify(obj: Record<string, unknown>, session: string): LogMessage | null {
    const type = this.str(obj.type);
    if (type !== "user" && type !== "assistant") return null;
    const message = this.rec(obj.message);
    if (!message) return null;
    const id = this.str(obj.uuid);
    if (!id) return null;
    const at = this.str(obj.timestamp);
    if (type === "assistant") {
      return { client: this.client, session, message: id, role: "assistant", at, text: this.blocksText(message.content, ["text"]).text, cwd: "" };
    }
    const { text, other } = this.blocksText(message.content, ["text"]);
    const human = this.str(message.role) === "user" && obj.isMeta !== true && obj.isSidechain !== true && obj.isCompactSummary !== true && obj.isVisibleInTranscriptOnly !== true && !other && text.trim() !== "" && !GENERATED.test(text);
    return { client: this.client, session, message: id, role: human ? "user" : "other", at, text, cwd: "" };
  }

  private async scan(path: string, session: string): Promise<Scan> {
    let parsed = 0;
    let garbage = 0;
    let typedMessages = 0;
    let meta = 0;
    let cwd = "";
    const messages: LogMessage[] = [];
    for await (const { obj } of this.jsonLines(path)) {
      if (!obj) {
        garbage++;
        continue;
      }
      parsed++;
      const type = this.str(obj.type);
      if (type === "user" || type === "assistant") typedMessages++;
      else if (META_TYPES.has(type)) meta++;
      if (!cwd && this.str(obj.cwd)) cwd = this.str(obj.cwd);
      const msg = this.classify(obj, session);
      if (msg) messages.push(msg);
    }
    for (const m of messages) m.cwd = cwd; // the session's project is its first recorded cwd
    // one unparseable line can be the torn tail of a running session; several, with nothing parsed, cannot
    const unknownFormat = (parsed > 0 && messages.length === 0 && (typedMessages > 0 || meta === 0)) || (parsed === 0 && garbage >= 2);
    return { cwd, messages, unknownFormat };
  }

  /** The first cwd a session file records, reading at most its first lines. */
  private async firstCwd(path: string): Promise<string> {
    let seen = 0;
    try {
      for await (const { obj } of this.jsonLines(path)) {
        if (obj && this.str(obj.cwd)) return this.str(obj.cwd);
        if (++seen >= 50) break;
      }
    } catch {
      // unreadable: not a candidate
    }
    return "";
  }
}
