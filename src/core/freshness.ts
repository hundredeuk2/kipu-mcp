// Records that no longer say what is true. They are found on read and shown where an agent looks anyway (the
// set_work_context answer, resume_context and the session-start summary, doctor), so the agent reading the
// ledger is the one that fixes it. Nothing is changed automatically: the ledger cannot know the right next action.
//
// Each rule is a FreshnessRule; a new one is a new class in FreshnessPolicy's list, nothing else changes.
// "Commits piled up but the record did not move" was tried and left out: work moves in sprints of minutes, so
// any time or count threshold flagged the normal flow (record, then many commits) and missed the real case.

import { CLOSED_STATUSES, type WorkRecord } from "./domain/records.ts";

export interface NeedsUpdate {
  work: string;
  reason: string;
}

/** Fixed reason codes for data consumers (the goal graph's works[].needs_update); the prose is for agents. */
export type NeedsUpdateCode = "closed_with_old_next" | "closed_still_waiting";

export abstract class FreshnessRule {
  /** stable code for screens */
  abstract readonly code: NeedsUpdateCode;
  /** what an agent should do about it */
  abstract readonly reason: string;
  abstract appliesTo(work: WorkRecord): boolean;
}

export const OLD_NEXT_REASON = "closed, but next_action was set before the close; update it or clear it (\"\")";
export const CLOSED_WAITING_REASON = "closed, but still waiting on the user; clear waiting_on_user (\"\") or reopen it";

/**
 * A work is done/dropped, still has a next action, and that next action was set (or the work created) before the
 * close (work 202). Changing both in one call is not flagged. Unreadable times are not flagged.
 */
export class ClosedWithOldNext extends FreshnessRule {
  readonly code = "closed_with_old_next" as const;
  readonly reason = OLD_NEXT_REASON;

  appliesTo(w: WorkRecord): boolean {
    if (!CLOSED_STATUSES.has(w.status) || !w.next_action) return false;
    const history = [...w.history].reverse();
    const closed = history.find((h) => h.field === "status" && h.to === w.status);
    if (!closed) return false;
    const nextAt = history.find((h) => h.field === "next_action")?.at ?? w.created_at;
    const close = Date.parse(closed.at);
    const next = Date.parse(nextAt);
    return !Number.isNaN(close) && !Number.isNaN(next) && close > next;
  }
}

/** A closed work waits for nobody: what it still asks the person is either answered or lost. */
export class ClosedStillWaiting extends FreshnessRule {
  readonly code = "closed_still_waiting" as const;
  readonly reason = CLOSED_WAITING_REASON;

  appliesTo(w: WorkRecord): boolean {
    return CLOSED_STATUSES.has(w.status) && !!w.waiting_on_user;
  }
}

export class FreshnessPolicy {
  readonly #rules: readonly FreshnessRule[];

  constructor(rules: readonly FreshnessRule[] = [new ClosedWithOldNext(), new ClosedStillWaiting()]) {
    this.#rules = rules;
  }

  codes(w: WorkRecord): NeedsUpdateCode[] {
    return this.#rules.filter((r) => r.appliesTo(w)).map((r) => r.code);
  }

  /** Why this work needs an update, for an agent ("" when it does not). */
  reason(w: WorkRecord): string {
    return this.#rules
      .filter((r) => r.appliesTo(w))
      .map((r) => r.reason)
      .join("; ");
  }

  /** True when the given rule fires (the Stop hook names one case). */
  has(w: WorkRecord, code: NeedsUpdateCode): boolean {
    return this.#rules.some((r) => r.code === code && r.appliesTo(w));
  }

  /** Works that need a person or agent to update them, most recently changed first. */
  list(works: Iterable<WorkRecord>): NeedsUpdate[] {
    return [...works]
      .filter((w) => this.reason(w))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((w) => ({ work: w.id, reason: this.reason(w) }));
  }
}
