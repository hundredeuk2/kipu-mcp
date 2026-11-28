// One work item and the rules for changing it. Callers never edit a WorkRecord: they ask a WorkItem for the
// changed item, which also returns the history entries that say what moved and why.

import { LedgerError } from "../errors.ts";
import { CLOSED_STATUSES, OPEN_STATUSES, type HistoryEntry, type WorkRecord, type WorkStatus } from "./records.ts";

/** What a caller asks to change; undefined leaves a field as it is, "" clears a link or a text. */
export interface WorkChange {
  purpose?: string;
  status?: WorkStatus;
  next_action?: string;
  waiting_on_user?: string;
  parent?: string;
  replaced_by?: string;
  top_level?: boolean;
}

/** Who writes, when and why: stamped on every history entry of one change. */
export interface ChangeStamp {
  at: string;
  client: string;
  reason: string;
}

export class WorkItem {
  readonly #record: WorkRecord;

  private constructor(record: WorkRecord) {
    this.#record = record;
  }

  /** The item a stored record describes; the record is copied, so the caller's object stays theirs. */
  static from(record: WorkRecord): WorkItem {
    return new WorkItem(WorkItem.copy(record));
  }

  private static copy(record: WorkRecord): WorkRecord {
    return { ...record, history: record.history.map((h) => ({ ...h })) };
  }

  /** A new work item, active unless a status is given. Linking up says it is not top-level. */
  static create(id: string, change: WorkChange & { purpose: string }, stamp: ChangeStamp): WorkItem {
    const status = change.status ?? "active";
    const parent = change.parent ?? "";
    const replacedBy = change.replaced_by ?? "";
    const waiting = change.waiting_on_user ?? "";
    const topLevel = !parent && change.top_level === true;
    const { at, client, reason } = stamp;
    return new WorkItem({
      id,
      purpose: change.purpose,
      status,
      next_action: change.next_action ?? "",
      waiting_on_user: waiting,
      parent,
      replaced_by: replacedBy,
      top_level: topLevel,
      created_at: at,
      updated_at: at,
      client,
      history: [
        { at, client, field: "created", from: "", to: status, reason },
        ...(waiting ? [{ at, client, field: "waiting_on_user", from: "", to: waiting, reason }] : []),
        ...(parent ? [{ at, client, field: "parent", from: "", to: parent, reason }] : []),
        ...(replacedBy ? [{ at, client, field: "replaced_by", from: "", to: replacedBy, reason }] : []),
        ...(topLevel ? [{ at, client, field: "top_level", from: "false", to: "true", reason }] : []),
      ],
    });
  }

  get id(): string {
    return this.#record.id;
  }
  get status(): WorkStatus {
    return this.#record.status;
  }
  get parent(): string {
    return this.#record.parent;
  }
  get replacedBy(): string {
    return this.#record.replaced_by;
  }
  get isOpen(): boolean {
    return OPEN_STATUSES.has(this.#record.status);
  }
  get isClosed(): boolean {
    return CLOSED_STATUSES.has(this.#record.status);
  }

  /** A copy of the stored shape; changing it changes nothing here. */
  toRecord(): WorkRecord {
    return WorkItem.copy(this.#record);
  }

  /**
   * The item after `change`, and what moved. A status change needs a reason; a top-level work has no parent.
   * Nothing moved: the same item and no entries.
   */
  update(change: WorkChange, stamp: ChangeStamp): { item: WorkItem; changed: HistoryEntry[] } {
    const w = this.#record;
    // linking a work up says it is not top-level
    const topLevel = change.parent ? false : change.top_level;
    const changed: HistoryEntry[] = [];
    const entry = (field: string, from: string, to: string) => changed.push({ at: stamp.at, client: stamp.client, field, from, to, reason: stamp.reason });
    if (change.purpose !== undefined && change.purpose !== w.purpose) entry("purpose", w.purpose, change.purpose);
    if (change.status !== undefined && change.status !== w.status) {
      if (!stamp.reason) throw new LedgerError("reason_required", `changing status ${w.status} → ${change.status} needs a reason`);
      entry("status", w.status, change.status);
    }
    if (change.next_action !== undefined && change.next_action !== w.next_action) entry("next_action", w.next_action, change.next_action);
    if (change.waiting_on_user !== undefined && change.waiting_on_user !== w.waiting_on_user) entry("waiting_on_user", w.waiting_on_user, change.waiting_on_user);
    if (change.parent !== undefined && change.parent !== w.parent) entry("parent", w.parent, change.parent);
    if (change.replaced_by !== undefined && change.replaced_by !== w.replaced_by) entry("replaced_by", w.replaced_by, change.replaced_by);
    if (topLevel !== undefined && topLevel !== w.top_level) {
      if (topLevel && (change.parent ?? w.parent)) LedgerError.invalid(`work item ${w.id} has parent "${w.parent}"; clear it (parent "") to mark it top-level`);
      entry("top_level", String(w.top_level), String(topLevel));
    }
    if (changed.length === 0) return { item: this, changed };
    const item = new WorkItem({
      ...w,
      purpose: change.purpose ?? w.purpose,
      status: change.status ?? w.status,
      next_action: change.next_action ?? w.next_action,
      waiting_on_user: change.waiting_on_user ?? w.waiting_on_user,
      parent: change.parent ?? w.parent,
      replaced_by: change.replaced_by ?? w.replaced_by,
      top_level: topLevel ?? w.top_level,
      updated_at: stamp.at,
      history: [...w.history, ...changed],
    });
    return { item, changed };
  }
}
