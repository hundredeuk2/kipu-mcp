// Stop hook (read-only for records): before the agent ends its turn, check the work this session committed to.
// A commit made in this session whose `Ledger-Work: <id>` trailer names a work that was not written during the
// session (or does not exist, or was closed with its old next action) sends the agent back once with what to fix.
// Each commit is brought up at most once per session, and the agent may answer "nothing changed": a reminder that
// can only be silenced by writing would fill the ledger with filler.
//
// Claude Code passes {session_id, cwd, stop_hook_active, ...} on stdin and continues the turn on
// {"decision": "block", "reason": "..."}. The session start comes from the session-start hook (state.ts): the
// transcript format is internal to Claude Code, so it is not read. Without that mark the hook stays quiet.

import { Ledger, resolveRoot, type LogEnv, PRODUCT_NAME } from "../core/index.ts";
import { readWorkCommits } from "../core/activity.ts";
import { FreshnessPolicy } from "../core/freshness.ts";
import { hookStateDir, readSessionState, sessionId, writeSessionState } from "./state.ts";

export interface StopHookInput {
  stdin: string;
  cwd: string;
  root?: string;
  env?: NodeJS.ProcessEnv;
  logs?: LogEnv;
  gitBin?: string;
  /** session state folder (tests); default hookStateDir() */
  stateDir?: string;
}

interface StopPayload {
  session_id?: unknown;
  cwd?: unknown;
  stop_hook_active?: unknown;
}

/** Returns what to print ("" for nothing). Never throws: a hook must not break the session. */
export async function stopHook(input: StopHookInput): Promise<string> {
  try {
    const p = (input.stdin.trim() ? JSON.parse(input.stdin) : {}) as StopPayload;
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
  } catch {
    return "";
  }
}
