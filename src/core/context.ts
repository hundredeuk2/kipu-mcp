// Where the ledger lives and who is calling. Shared by the MCP server, the CLI and the hook.

import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ENV_ROOT, PRODUCT_NAME } from "../name.ts";
import type { Ledger } from "./ledger.ts";
import { ledgerHome } from "./scope.ts";

/** Nearest folder at or above `start` that has a `.git` entry (a worktree's `.git` is a file). */
export function findRepoRoot(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    try {
      statSync(join(dir, ".git"));
      return dir;
    } catch {
      // keep walking up
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Explicit root (flag or env) wins; otherwise the repository around `cwd`. Worktrees of one repository
 * share one ledger: from a linked worktree this is the main worktree (or the worktree itself when the
 * repository has none, e.g. a bare clone).
 */
export function resolveRoot(cwd: string, explicit?: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const given = explicit || env[ENV_ROOT];
  if (given) return resolve(cwd, given);
  const found = findRepoRoot(cwd);
  return found && ledgerHome(found);
}

export const NO_REPO_MESSAGE = `${PRODUCT_NAME}: not inside a git repository. Run it from your project, or set ${ENV_ROOT}.`;

/** Map an MCP clientInfo name to a short, stable client label. */
export function clientLabel(name: string | undefined): string {
  const n = (name ?? "").toLowerCase();
  if (!n) return "unknown";
  if (n.includes("claude-code") || n === "claude code") return "claude-code";
  if (n.includes("codex")) return "codex";
  if (n === "claude-ai" || n.includes("claude-desktop") || n === "claude desktop") return "claude-desktop";
  return n.replace(/[^a-z0-9._-]+/g, "-").slice(0, 32) || "unknown";
}

// ── text rendering of resume_context, used by the hook and `resume` ──

export type ResumeResult = Awaited<ReturnType<Ledger["resume"]>>;

export function renderResume(r: ResumeResult, maxChars = 1500): string {
  if (!r.found) return r.message;
  const out: string[] = [];
  const w = r.work;
  out.push(`[${PRODUCT_NAME}] Work ${w.id} (${w.status}): ${w.purpose}`);
  // "2026-11-27T19:06:00.000+09:00" → "2026-11-27 19:06 +09:00"
  out.push(`As of ${r.as_of.slice(0, 10)} ${r.as_of.slice(11, 16)} ${r.as_of.slice(23)}; later records: resume_context`);
  // first after the header: what the person has to answer outlives any cut below
  if (r.waiting_on_user?.length) out.push(`Waiting on you: ${r.waiting_on_user.map((x) => `${x.work} (${x.purpose}) — ${x.ask}`).join("; ")}`);
  if (r.needs_update?.length) {
    const byReason = new Map<string, string[]>();
    for (const n of r.needs_update) byReason.set(n.reason, [...(byReason.get(n.reason) ?? []), n.work]);
    out.push(`Needs update: ${[...byReason].map(([reason, ids]) => `${ids.join(", ")} — ${reason}`).join("; ")}`);
  }
  if (w.goal_path?.length) out.push(`Toward: ${w.goal_path.map((g) => `${g.id} (${g.purpose})`).join(" ‹ ")}`);
  if (w.replaced_by) out.push(`Replaced by: ${w.replaced_by}`);
  if (w.next_action) out.push(`Next: ${w.next_action}`);
  if (w.last_status_change) {
    const c = w.last_status_change;
    out.push(`Last status change: ${c.from} → ${c.to}${c.reason ? ` (${c.reason})` : ""}`);
  }
  if (r.decisions.length) {
    out.push("Current decisions:");
    for (const d of r.decisions) out.push(`- ${d.id} [${d.provenance}] ${d.choice}${d.reason ? ` — ${d.reason}` : ""}`);
    if (r.more_decisions) out.push(`- (+${r.more_decisions} more: search_records work_id=${w.id})`);
  } else {
    out.push("Current decisions: none recorded");
  }
  if (r.recent_supersessions.length) {
    out.push("Recently superseded:");
    for (const s of r.recent_supersessions) out.push(`- ${s.old_id} "${s.old_choice}" → ${s.new_id}: ${s.change_reason}`);
  }
  if (r.other_open.length) out.push(`Other open work: ${r.other_open.map((o) => `${o.id} (${o.purpose})`).join(", ")}`);
  return fit(out, maxChars);
}

function fit(lines: string[], maxChars: number): string {
  const tail = "… (more: resume_context)";
  let text = lines.join("\n");
  if (text.length <= maxChars) return text;
  const kept: string[] = [];
  let size = 0;
  for (const l of lines) {
    const add = (kept.length ? 1 : 0) + l.length;
    if (size + add + tail.length + 1 > maxChars) break;
    kept.push(l);
    size += add;
  }
  if (kept.length === 0) return `${lines[0]!.slice(0, maxChars - tail.length - 1)}\n${tail}`;
  text = `${kept.join("\n")}\n${tail}`;
  return text;
}
