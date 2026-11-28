// Claude Code: <CLAUDE_CONFIG_DIR or ~/.claude>/projects/<encoded cwd>/<session>.jsonl
//   message id = the line's `uuid`; the session's project = the first `cwd` recorded on its lines

import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathForms, type ProjectScope } from "../scope.ts";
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

  constructor(claudeDir: string) {
    super();
    this.#dir = claudeDir;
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

  /** `compact_boundary` system lines: when, why (auto/manual) and the context size before and after. */
  protected async gatherCompactions(scope: ProjectScope, opts: CompactionOptions): Promise<Compaction[] | null> {
    const files = await this.sessionFiles(scope);
    if (files === null) return null;
    const out: Compaction[] = [];
    for (const f of files) {
      if (opts.since && f.mtime < opts.since.getTime()) break; // newest first: the rest are older
      const cwd = await this.firstCwd(f.path);
      if (!cwd || !scope.contains(cwd) || (opts.humanOnly && !scope.isHuman(cwd))) continue;
      const session = basename(f.path, ".jsonl");
      for await (const { obj } of this.jsonLines(f.path, (line) => line.includes('"compact_boundary"'))) {
        if (!obj || this.str(obj.type) !== "system" || this.str(obj.subtype) !== "compact_boundary") continue;
        const meta = this.rec(obj.compactMetadata) ?? {};
        const trigger = this.str(meta.trigger);
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
        out.push({ client: this.client, session, at: this.str(obj.timestamp), trigger: trigger === "auto" || trigger === "manual" ? trigger : null, tokens_before: num(meta.preTokens), tokens_after: num(meta.postTokens) });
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
