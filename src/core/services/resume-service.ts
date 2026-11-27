// resume_context: where the in-progress work stands — its goal path, next action, current decisions, what waits
// for the person and which records are no longer true — capped so it fits a session's start.

import type { Clock } from "../clock.ts";
import { Briefs, READ_LIMITS } from "../briefs.ts";
import { LedgerError } from "../errors.ts";
import type { FreshnessPolicy } from "../freshness.ts";
import { safeLinks, localIso } from "../graph.ts";
import { isSafeId } from "../ids.ts";
import { CLOSED_STATUSES, OPEN_STATUSES } from "../domain/records.ts";
import type { ProvenanceJudge } from "../provenance.ts";
import type { SnapshotReader } from "../store/record-store.ts";

export class ResumeService {
  readonly #store: SnapshotReader;
  readonly #provenance: ProvenanceJudge;
  readonly #freshness: FreshnessPolicy;
  readonly #clock: Clock;

  constructor(store: SnapshotReader, provenance: ProvenanceJudge, freshness: FreshnessPolicy, clock: Clock) {
    this.#store = store;
    this.#provenance = provenance;
    this.#freshness = freshness;
    this.#clock = clock;
  }

  async resume(input: { work_id?: string }) {
    if (input.work_id !== undefined && !isSafeId(input.work_id)) LedgerError.invalid("work_id is not a valid id");
    const snap = await this.#store.load();
    const open = [...snap.work.values()].filter((w) => OPEN_STATUSES.has(w.status)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const work = input.work_id ? snap.work.get(input.work_id) : open[0];
    if (!work) {
      return { found: false as const, message: input.work_id ? `No work item "${input.work_id}" is recorded.` : "No active work item is recorded." };
    }
    const forWork = [...snap.decisions.values()].filter((d) => d.work === work.id).sort((a, b) => b.created_at.localeCompare(a.created_at));
    const current = forWork.filter((d) => d.status === "current" && !snap.successor.has(d.id));
    const lastStatus = [...work.history].reverse().find((h) => h.field === "status");
    // the goals above this work, nearest first (cycle-safe, at most 5)
    const parents = safeLinks(snap.work, "parent").links;
    const goalPath: Array<{ id: string; purpose: string; status: string }> = [];
    for (let p = parents.get(work.id); p && goalPath.length < 5; p = parents.get(p)) {
      const g = snap.work.get(p)!;
      goalPath.push({ id: g.id, purpose: Briefs.clip(g.purpose, READ_LIMITS.brief), status: g.status });
    }
    const reading = this.#provenance.reading();
    const decisions = [];
    for (const d of current.slice(0, 8)) {
      decisions.push({
        id: d.id,
        choice: Briefs.clip(d.choice, READ_LIMITS.choice),
        reason: Briefs.clip(d.reason, READ_LIMITS.reason),
        decided_by: d.decided_by,
        provenance: await reading.of(d),
      });
    }
    const stale = this.#freshness.list(snap.work.values()).slice(0, 3);
    // every work's, not only the one summarized: what the person is asked must not hide behind another work
    const waiting = [...snap.work.values()]
      .filter((w) => w.waiting_on_user && !CLOSED_STATUSES.has(w.status))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 5)
      .map((w) => ({ work: w.id, purpose: Briefs.clip(w.purpose, 60), ask: Briefs.clip(w.waiting_on_user, READ_LIMITS.next_action) }));
    const base = {
      found: true as const,
      /** when this answer was made: a summary kept in a long session can be days old */
      as_of: localIso(this.#clock.now()),
      ...(waiting.length ? { waiting_on_user: waiting } : {}),
      ...(stale.length ? { needs_update: stale } : {}),
      work: {
        id: work.id,
        purpose: Briefs.clip(work.purpose, READ_LIMITS.purpose),
        status: work.status,
        next_action: Briefs.clip(work.next_action, READ_LIMITS.next_action),
        updated_at: Briefs.clip(work.updated_at, READ_LIMITS.stamp),
        ...(goalPath.length ? { goal_path: goalPath } : {}),
        ...(work.replaced_by ? { replaced_by: work.replaced_by } : {}),
        ...(lastStatus
          ? {
              last_status_change: {
                from: Briefs.clip(lastStatus.from, READ_LIMITS.status),
                to: Briefs.clip(lastStatus.to, READ_LIMITS.status),
                reason: Briefs.clip(lastStatus.reason, READ_LIMITS.reason),
                at: Briefs.clip(lastStatus.at, READ_LIMITS.stamp),
              },
            }
          : {}),
      },
      decisions,
      more_decisions: Math.max(0, current.length - 8),
      recent_supersessions: forWork
        .filter((d) => d.supersedes)
        .slice(0, 3)
        .map((d) => ({
          old_id: d.supersedes,
          old_choice: Briefs.clip(snap.decisions.get(d.supersedes)?.choice ?? "", READ_LIMITS.brief),
          new_id: d.id,
          new_choice: Briefs.clip(d.choice, READ_LIMITS.brief),
          change_reason: Briefs.clip(d.change_reason, READ_LIMITS.reason),
          at: Briefs.clip(d.created_at, READ_LIMITS.stamp),
        })),
      other_open: open
        .filter((w) => w.id !== work.id)
        .slice(0, 5)
        .map((w) => ({ id: w.id, purpose: Briefs.clip(w.purpose, 60) })),
    };
    // whole-response cap: drop the least important lists first
    const kept = Briefs.fit(base.decisions, READ_LIMITS.resumeTotal, (list) => ({ ...base, decisions: list }));
    const omitted = base.decisions.length - kept.length;
    return { ...base, decisions: kept, more_decisions: base.more_decisions + omitted };
  }
}
