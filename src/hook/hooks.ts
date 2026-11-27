// Agent hooks (read-only for records): what the ledger says when a session starts and before an agent stops.
// AgentHook keeps the one promise every hook makes — it never throws, so it cannot break a session — and each
// subclass only decides what to print ("" for nothing).

import { Ledger, renderResume, resolveRoot, PRODUCT_NAME, type LogEnv } from "../core/index.ts";
import { readWorkCommits } from "../core/activity.ts";
import { FreshnessPolicy } from "../core/freshness.ts";
import { hookStateDir, markSessionStart, readSessionState, sessionId, writeSessionState } from "./state.ts";

export interface HookInput {
  /** what the agent passed on stdin (JSON with cwd, session_id, ...) */
  stdin: string;
  cwd: string;
  root?: string;
  env?: NodeJS.ProcessEnv;
  logs?: LogEnv;
  /** session state folder (tests); default hookStateDir() */
  stateDir?: string;
  /** session start: JSON for the agent (default) or plain text */
  format?: "json" | "text";
  /** git executable (tests) */
  gitBin?: string;
}

export abstract class AgentHook {
  /** the name after `hook` on the command line */
  abstract readonly event: string;

  protected abstract handle(input: HookInput): Promise<string>;

  /** What to print ("" for nothing). Never throws. */
  async run(input: HookInput): Promise<string> {
    try {
      return await this.handle(input);
    } catch {
      return "";
    }
  }
}

/**
 * Session start: the resume summary of the in-progress work item, at most ~1,500 characters, or nothing when there
 * is no ledger or no active work. It also notes when the session started (state.ts, outside the repository) for
 * the Stop hook. Claude Code and Codex both pass {cwd, session_id, ...} as JSON on stdin and accept
 * {"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": "..."}} on stdout.
 */
export class SessionStartHook extends AgentHook {
  static readonly MAX_CHARS = 1500;
  readonly event = "session-start";

  protected async handle(input: HookInput): Promise<string> {
    let cwd = input.cwd;
    let session: string | null = null;
    try {
      const payload = input.stdin.trim() ? (JSON.parse(input.stdin) as { cwd?: unknown; session_id?: unknown }) : {};
      if (typeof payload.cwd === "string" && payload.cwd) cwd = payload.cwd;
      session = sessionId(payload.session_id);
    } catch {
      // not JSON: keep the process cwd
    }
    const root = resolveRoot(cwd, input.root, input.env);
    if (!root) return "";
    const ledger = new Ledger(root, input.logs ? { logs: input.logs } : {});
    if (!(await ledger.exists())) return "";
    if (session) await markSessionStart(input.stateDir ?? hookStateDir(input.env), session, new Date()).catch(() => undefined);
    const result = await ledger.resume({});
    await ledger.logUsage("hook_session_start", "hook", result.found ? 1 : 0, true);
    if (!result.found) return "";
    const text = renderResume(result, SessionStartHook.MAX_CHARS);
    if (input.format === "text") return text;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } });
  }
}

/**
 * Stop: before the agent ends its turn, check the work this session committed to. A commit made in this session
 * whose `Ledger-Work: <id>` trailer names a work that was not written during the session (or does not exist, or
 * was closed with its old next action) sends the agent back once with what to fix. Each commit is brought up at
 * most once per session, and the agent may answer "nothing changed": a reminder that can only be silenced by
 * writing would fill the ledger with filler.
 *
 * Claude Code and Codex both pass {session_id, cwd, stop_hook_active, ...} on stdin and continue the turn on
 * {"decision": "block", "reason": "..."}. The session start comes from the session-start hook (state.ts): the
 * transcript format is internal to Claude Code, so it is not read. Without that mark the hook stays quiet.
 */
export class StopHook extends AgentHook {
  readonly event = "stop";
  readonly #freshness: FreshnessPolicy;

  constructor(freshness: FreshnessPolicy = new FreshnessPolicy()) {
    super();
    this.#freshness = freshness;
  }

  protected async handle(input: HookInput): Promise<string> {
    const p = (input.stdin.trim() ? JSON.parse(input.stdin) : {}) as { session_id?: unknown; cwd?: unknown; stop_hook_active?: unknown };
    // already sent back once in this stop: let it end
    if (p.stop_hook_active === true) return "";
    const session = sessionId(p.session_id);
    if (!session) return "";
    const cwd = typeof p.cwd === "string" && p.cwd ? p.cwd : input.cwd;
    const root = resolveRoot(cwd, input.root, input.env);
    if (!root) return "";
    const ledger = new Ledger(root, input.logs ? { logs: input.logs } : {});
    if (!(await ledger.exists())) return "";
    const dir = input.stateDir ?? hookStateDir(input.env);
    const state = await readSessionState(dir, session);
    if (!state) return "";
    const started = new Date(state.started_at);
    const commits = await readWorkCommits(cwd, { since: started, ...(input.gitBin ? { gitBin: input.gitBin } : {}) });
    if (!commits?.length) return "";

    const reminded = new Set(state.reminded);
    const fresh = commits.filter((c) => !reminded.has(c.sha));
    if (!fresh.length) return "";

    const snap = await ledger.load();
    const since = started.getTime();
    const written = (id: string) =>
      Date.parse(snap.work.get(id)!.updated_at) >= since || [...snap.decisions.values()].some((d) => d.work === id && Date.parse(d.created_at) >= since);
    const byWork = new Map<string, number>();
    for (const c of fresh) for (const w of c.works) byWork.set(w, (byWork.get(w) ?? 0) + 1);
    const lines: string[] = [];
    for (const [id, n] of byWork) {
      const w = snap.work.get(id);
      const count = `${n} commit${n > 1 ? "s" : ""}`;
      if (!w) lines.push(`- ${id}: ${count}, no such work (create it or fix the trailer)`);
      else if (!written(id)) lines.push(`- ${id}: ${count}, record not updated this session`);
      else if (new FreshnessPolicy().has(w, "closed_with_old_next")) lines.push(`- ${id}: closed with its old next action (update or clear it)`);
    }

    await writeSessionState(dir, session, { ...state, reminded: [...reminded, ...fresh.map((c) => c.sha)] });
    await ledger.logUsage("hook_stop", "hook", lines.length, true);
    if (!lines.length) return "";
    // short on purpose: it interrupts a stop, and "no change" must be a one-line way out (asked once per commit)
    const reason = [
      `[${PRODUCT_NAME}] This session's commits vs the ledger (asked once):`,
      ...lines,
      `Fix with set_work_context / record_decision, or reply "ledger: no change" and stop.`,
    ].join("\n");
    return JSON.stringify({ decision: "block", reason });
  }
}
