// Session-start hook (read-only for records): print the resume summary of the in-progress work item,
// at most ~1,500 characters, or nothing at all when there is no ledger or no active work. It also notes when the
// session started (state.ts, outside the repository) for the Stop hook.
// Claude Code and Codex both pass {cwd, session_id, ...} as JSON on stdin and accept
// {"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": "..."}} on stdout.

import { Ledger, renderResume, resolveRoot, type LogEnv } from "../core/index.ts";
import { hookStateDir, markSessionStart, sessionId } from "./state.ts";

export const HOOK_MAX_CHARS = 1500;

export interface HookInput {
  stdin: string;
  cwd: string;
  format: "json" | "text";
  root?: string;
  env?: NodeJS.ProcessEnv;
  logs?: LogEnv;
  /** session state folder (tests); default hookStateDir() */
  stateDir?: string;
}

/** Returns what to print ("" for nothing). Never throws: a hook must not break session start. */
export async function sessionStartHook(input: HookInput): Promise<string> {
  try {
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
    const text = renderResume(result, HOOK_MAX_CHARS);
    if (input.format === "text") return text;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } });
  } catch {
    return "";
  }
}
