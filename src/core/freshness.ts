// Records that no longer say what is true. They are found on read and shown where an agent looks anyway (the
// set_work_context answer, resume_context and the session-start summary, doctor), so the agent reading the
// ledger is the one that fixes it. Nothing is changed automatically: the ledger cannot know the right next action.
//
// Two rules, both seen in use: a work closed while its next action still described the steps before the close
// (work 202), and a work closed while it still says it waits for the person (live-view). "Commits piled up but the record did not move" was tried against this repository's
// history and left out: work here moves in sprints of minutes, so any time or count threshold flagged the normal
// flow (record, then many commits) and missed the real case.

import { CLOSED_STATUSES, type WorkRecord } from "./records.ts";

export interface NeedsUpdate {
  work: string;
  reason: string;
}

export const OLD_NEXT_REASON = "closed, but next_action was set before the close; update it or clear it (\"\")";

/**
 * True when the work is done/dropped, still has a next action, and that next action was set (or the work created)
 * before the close. Changing both in one call is not flagged. Unreadable times are not flagged.
 */
export function closedWithOldNext(w: WorkRecord): boolean {
  if (!CLOSED_STATUSES.has(w.status) || !w.next_action) return false;
  const history = [...w.history].reverse();
  const closed = history.find((h) => h.field === "status" && h.to === w.status);
  if (!closed) return false;
  const nextAt = history.find((h) => h.field === "next_action")?.at ?? w.created_at;
  const close = Date.parse(closed.at);
  const next = Date.parse(nextAt);
  return !Number.isNaN(close) && !Number.isNaN(next) && close > next;
}

export const CLOSED_WAITING_REASON = "closed, but still waiting on the user; clear waiting_on_user (\"\") or reopen it";

/** A closed work waits for nobody: what it still asks the person is either answered or lost. */
export function closedStillWaiting(w: WorkRecord): boolean {
  return CLOSED_STATUSES.has(w.status) && !!w.waiting_on_user;
}

/** Fixed reason codes for data consumers (the goal graph's works[].needs_update); the prose above is for agents. */
export type NeedsUpdateCode = "closed_with_old_next" | "closed_still_waiting";

export function needsUpdateCodes(w: WorkRecord): NeedsUpdateCode[] {
  return [...(closedWithOldNext(w) ? ["closed_with_old_next" as const] : []), ...(closedStillWaiting(w) ? ["closed_still_waiting" as const] : [])];
}

/** Why this work needs an update, for an agent ("" when it does not). */
export function needsUpdateReason(w: WorkRecord): string {
  return [closedWithOldNext(w) ? OLD_NEXT_REASON : "", closedStillWaiting(w) ? CLOSED_WAITING_REASON : ""].filter(Boolean).join("; ");
}

/** Works that need a person or agent to update them, most recently changed first. */
export function needsUpdate(works: Iterable<WorkRecord>): NeedsUpdate[] {
  return [...works]
    .filter((w) => needsUpdateReason(w))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map((w) => ({ work: w.id, reason: needsUpdateReason(w) }));
}
