// The goal map as data: where the work was heading (parent links), where it is now (status, next action),
// and what changed and why (events). Read-only and independent of any screen: the terminal pane, a VS Code
// panel or a terminal graph all draw from these three lists. Shape = contract v1.1 (docs/tasks/197): v1 plus
// optional fields that put the gaps and uncertainty in the data (a clean picture of missing records is wrong).
//
// Consumer rule: ignore event kinds you do not know. New kinds are added under this rule with a `minor` bump only.
// Every time in the output is a real stored time; a record whose time cannot be read is left out, never filled in.

import type { ActivityUnavailable } from "./activity.ts";
import type { NeedsUpdateCode } from "./freshness.ts";
import type { Provenance, WorkRecord, WorkStatus } from "./domain/records.ts";

export const GOAL_GRAPH_VERSION = 1;
export const GOAL_GRAPH_MINOR = 1;

export interface GraphWork {
  id: string;
  purpose: string;
  status: WorkStatus;
  parent: string | null;
  replaced_by: string | null;
  next_action: string;
  /** optional: what the work waits for the person to decide or approve; absent when nothing */
  waiting_on_user?: string;
  created_at: string;
  updated_at: string;
  /** v1.1: a person said it has no goal above it. No parent and false = "goal link not recorded", not "top level". */
  top_level_confirmed: boolean;
  /** v1.1: time of the work's latest stored change (its whole history and its decisions, not only the exported events) */
  last_event_at: string;
  /** v1.1: the current parent was attached after the work was created (or by hand, so when is unknown) */
  parent_linked_late: boolean;
  /** optional: why the record no longer says what is true (fixed codes); absent when no rule fires, not "verified true" */
  needs_update?: NeedsUpdateCode[];
}

export interface GraphEvidence {
  client: string;
  session: string | null;
  message: string | null;
  /** at most 200 characters, secrets masked */
  quote: string;
}

export interface GraphDecision {
  id: string;
  work: string;
  choice: string;
  reason: string;
  decided_by: "user" | "agent";
  provenance: Provenance;
  status: "current" | "superseded";
  supersedes: string | null;
  superseded_by: string | null;
  created_at: string;
  evidence: GraphEvidence[];
  /** options considered, as recorded; always present, [] when none were recorded (not "there were none") */
  alternatives: string[];
}

export const EVENT_KINDS = [
  "work_created",
  "status_changed",
  "next_changed",
  "parent_changed",
  "decision_recorded",
  "decision_superseded",
  // v1.1 (consumers ignore kinds they do not know)
  "purpose_changed",
  "replaced_by_changed",
  "top_level_changed",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/**
 * One change, oldest first. `from`/`to` are what a screen shows: statuses for status_changed, next actions for
 * next_changed, purposes for purpose_changed, work ids for parent_changed and replaced_by_changed (null / "" when
 * there is none), "true"/"false" for top_level_changed, choices for decision_recorded (from null) and
 * decision_superseded.
 * `ref` is the decision id for decision events (the new one for decision_superseded), null otherwise.
 */
export interface GraphEvent {
  at: string;
  kind: EventKind;
  work: string;
  ref: string | null;
  from: string | null;
  to: string;
  reason: string;
  client: string;
}

/** v1.1: how much of the ledger this picture covers. */
export interface GraphCoverage {
  /** when this graph was made (same as the top-level generated_at) */
  generated_at: string;
  /** the ledger's latest stored change (whole history); null for an empty ledger. A fresh file can show old records. */
  last_record_at: string | null;
  /** the ledger's earliest stored time; null for an empty ledger. Days before it are "before the ledger", not gaps. */
  ledger_started_at: string | null;
  /** record files in this graph */
  files_read: number;
  /** record files left out (malformed, bad name, a time that cannot be read), with why; paths are inside the store folder */
  files_skipped: Array<{ path: string; reason: string }>;
  /** history entries left out of otherwise usable files (a time that cannot be read); always present, [] for none */
  entries_skipped: Array<{ path: string; reason: string; count: number }>;
  /** items left out because the graph hit its size limits (the newest are kept) */
  truncated: { works: number; decisions: number; events: number };
  /** why `activity` is missing, as a fixed code (activity.ts ACTIVITY_UNAVAILABLE); absent when it was read */
  activity_unavailable?: ActivityUnavailable;
}

/** v1.1: per local date of the commit's author date. A stand-in signal for unrecorded work, NOT a miss rate (activity.ts). */
export interface ActivityDay {
  date: string;
  commits: number;
  /** commits with a WORK_TRAILER or `Decision: <id>` trailer */
  commits_linked: number;
  ledger_events: number;
}

/**
 * Where the client compacted a session of this project that wrote to the ledger (added without a minor bump under
 * the consumer rule): from then on that session's agent worked from a summary of what came before.
 */
export interface GraphCompaction {
  at: string;
  client: string;
  /** the works that session wrote to through the ledger (its tools or CLI), in this graph: the lanes the mark crosses */
  works: string[];
  /** "auto" (the client freed context) or "manual" (/compact); null when the log does not say */
  trigger: "auto" | "manual" | null;
  tokens_before: number | null;
  tokens_after: number | null;
}

export interface GoalGraph {
  version: typeof GOAL_GRAPH_VERSION;
  minor: typeof GOAL_GRAPH_MINOR;
  generated_at: string;
  /** repository folder name */
  root: string;
  works: GraphWork[];
  decisions: GraphDecision[];
  events: GraphEvent[];
  coverage: GraphCoverage;
  activity?: ActivityDay[];
  /** compactions since the ledger started, oldest first; absent when none were found or they were not read */
  compactions?: GraphCompaction[];
}

const pad = (n: number, width = 2) => String(Math.abs(Math.trunc(n))).padStart(width, "0");

/**
 * ISO-8601 in this machine's time zone with its offset ("2026-11-26T01:07:04.240+09:00"), so the date reads
 * as the person's day. The offset is taken per instant (daylight saving). Unparseable input is returned as is.
 */
export function localIso(value: string | Date): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return typeof value === "string" ? value : "";
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${sign}${pad(off / 60)}:${pad(off % 60)}`
  );
}

/**
 * Parent links a screen can follow safely: a link to a missing work or one that closes a cycle (only possible
 * through hand edits) becomes null, so every work ends at a top-level one. Same for replaced_by chains.
 * Returns the cleaned links and what was dropped (for doctor).
 */
export function safeLinks(works: Map<string, WorkRecord>, field: "parent" | "replaced_by"): { links: Map<string, string>; issues: string[] } {
  const links = new Map<string, string>();
  const issues: string[] = [];
  for (const w of works.values()) {
    const target = w[field];
    if (!target) continue;
    if (!works.has(target)) issues.push(`work/${w.id}.md: ${field} "${target}" is not a recorded work item`);
    else links.set(w.id, target);
  }
  // break each cycle at its smallest id, so the result does not depend on file order
  const done = new Set<string>();
  for (const start of [...links.keys()].sort()) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: string | undefined = start;
    while (cur && !done.has(cur) && !onPath.has(cur)) {
      path.push(cur);
      onPath.add(cur);
      cur = links.get(cur);
    }
    if (cur && onPath.has(cur)) {
      const cycle = path.slice(path.indexOf(cur));
      const cut = [...cycle].sort()[0]!;
      issues.push(`work/${cut}.md: ${field} "${links.get(cut)}" closes a cycle (${[...cycle, cur].join(" → ")})`);
      links.delete(cut);
    }
    for (const p of path) done.add(p);
  }
  return { links, issues };
}

const HISTORY_KINDS: Record<string, EventKind> = {
  created: "work_created",
  status: "status_changed",
  next_action: "next_changed",
  parent: "parent_changed",
  purpose: "purpose_changed",
  replaced_by: "replaced_by_changed",
  top_level: "top_level_changed",
};

/** Stored times as this package writes them (ISO-8601 with Z or an offset). Anything else is unreadable. */
const STORED_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)$/;
export function isStoredTime(value: string): boolean {
  return STORED_TIME.test(value) && !Number.isNaN(Date.parse(value));
}

/** Work history entries as events. */
export function workEvents(w: WorkRecord): Array<GraphEvent & { ms: number }> {
  const out: Array<GraphEvent & { ms: number }> = [];
  for (const h of w.history) {
    const kind = HISTORY_KINDS[h.field];
    if (!kind) continue;
    out.push({
      ms: Date.parse(h.at),
      at: localIso(h.at),
      kind,
      work: w.id,
      ref: null,
      from: kind === "work_created" || h.from === "" ? null : h.from,
      to: h.to,
      reason: h.reason,
      client: h.client,
    });
  }
  return out;
}

/** The works as an indented tree (children under their parent, oldest first) for a terminal. */
export function renderGoalTree(g: GoalGraph): string {
  if (g.works.length === 0) return "no work items recorded";
  const children = new Map<string | null, GraphWork[]>();
  for (const w of g.works) children.set(w.parent, [...(children.get(w.parent) ?? []), w]);
  const current = new Map<string, number>();
  for (const d of g.decisions) if (d.status === "current") current.set(d.work, (current.get(d.work) ?? 0) + 1);
  const lines: string[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const w of children.get(parent) ?? []) {
      const status = w.replaced_by ? `${w.status} → ${w.replaced_by}` : w.status;
      const n = current.get(w.id);
      const unlinked = depth === 0 && !w.top_level_confirmed ? " · goal link not recorded" : "";
      lines.push(`${"  ".repeat(depth)}${w.id} [${status}] ${w.purpose}${n ? ` (${n} decision${n > 1 ? "s" : ""})` : ""}${unlinked}`);
      walk(w.id, depth + 1);
    }
  };
  walk(null, 0);
  const c = g.coverage;
  if (c.files_skipped.length) lines.push(`(${c.files_skipped.length} record file(s) skipped — ${c.files_skipped.map((f) => f.path).join(", ")}; see doctor)`);
  const cut = c.truncated.works + c.truncated.decisions + c.truncated.events;
  if (cut) lines.push(`(oldest left out: ${c.truncated.works} work, ${c.truncated.decisions} decisions, ${c.truncated.events} events)`);
  return lines.join("\n");
}

/** Commits and ledger events per local date since `since`; dates with neither are left out. */
export function activityByDay(commits: Array<{ at: string; linked: boolean }>, events: Array<{ ms: number }>, since: Date): ActivityDay[] {
  const days = new Map<string, ActivityDay>();
  const day = (date: string) => {
    let d = days.get(date);
    if (!d) days.set(date, (d = { date, commits: 0, commits_linked: 0, ledger_events: 0 }));
    return d;
  };
  for (const c of commits) {
    const d = day(localIso(c.at).slice(0, 10));
    d.commits++;
    if (c.linked) d.commits_linked++;
  }
  for (const e of events) if (e.ms >= since.getTime()) day(localIso(new Date(e.ms)).slice(0, 10)).ledger_events++;
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}
