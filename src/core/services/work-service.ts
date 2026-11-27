// set_work_context: create or change a work item. The rules of a change live on WorkItem; this service validates
// what the caller sent, checks links against the other records, and writes under the item's lock.

import type { Clock } from "../clock.ts";
import { Briefs } from "../briefs.ts";
import { LedgerError } from "../errors.ts";
import { FieldRules } from "../fields.ts";
import type { FreshnessPolicy } from "../freshness.ts";
import { isSafeId, keyedId, randomId } from "../ids.ts";
import { WORK_STATUSES, type WorkStatus } from "../domain/records.ts";
import { WorkItem, type WorkChange } from "../domain/work-item.ts";
import type { SnapshotReader, StoreHousekeeping, WorkReader, WorkWriter } from "../store/record-store.ts";

export interface SetWorkInput {
  work_id?: string;
  purpose?: string;
  status?: string;
  next_action?: string;
  /** what the work waits for the person to decide or approve; "" clears it */
  waiting_on_user?: string;
  /** the goal this work serves; "" clears it */
  parent?: string;
  /** the work that took over (needs status dropped); "" clears it */
  replaced_by?: string;
  /** true: a person says this work has no goal above it (needs no parent); false undoes it. Setting a parent clears it. */
  top_level?: boolean;
  reason?: string;
  request_key?: string;
}

type WorkStore = WorkReader & WorkWriter & SnapshotReader & StoreHousekeeping;

export class WorkService {
  readonly #store: WorkStore;
  readonly #fields: FieldRules;
  readonly #freshness: FreshnessPolicy;
  readonly #clock: Clock;

  constructor(store: WorkStore, fields: FieldRules, freshness: FreshnessPolicy, clock: Clock) {
    this.#store = store;
    this.#fields = fields;
    this.#freshness = freshness;
    this.#clock = clock;
  }

  async set(input: SetWorkInput, client: string) {
    const f = this.#fields;
    const purpose = f.line(input.purpose, "purpose");
    const reason = f.line(input.reason, "status_reason") ?? "";
    const key = f.line(input.request_key, "key");
    let status: WorkStatus | undefined;
    if (input.status !== undefined) {
      if (!(WORK_STATUSES as readonly string[]).includes(input.status)) LedgerError.invalid(`status must be one of ${WORK_STATUSES.join(", ")}`);
      status = input.status as WorkStatus;
    }
    if (input.work_id !== undefined && !isSafeId(input.work_id)) LedgerError.invalid("work_id must be lowercase letters, digits, '.', '_' or '-' (max 64)");
    const change: WorkChange = {
      ...(purpose !== undefined ? { purpose } : {}),
      ...(status !== undefined ? { status } : {}),
      ...this.optional("next_action", f.line(input.next_action, "next_action")),
      ...this.optional("waiting_on_user", f.line(input.waiting_on_user, "waiting_on_user")),
      ...this.optional("parent", f.workRef(input.parent, "parent")),
      ...this.optional("replaced_by", f.workRef(input.replaced_by, "replaced_by")),
    };
    if (input.top_level !== undefined && typeof input.top_level !== "boolean") LedgerError.invalid("top_level must be true or false");
    if (input.top_level === true && change.parent) LedgerError.invalid("a work item with a parent is not top-level; give one or the other");
    if (input.top_level !== undefined) change.top_level = input.top_level;
    await this.#store.init();

    for (let attempt = 0; attempt < 5; attempt++) {
      const id = input.work_id ?? (key ? keyedId("w", key) : randomId("w"));
      const outcome = await this.#store.lock(`work-${id}`, async () => {
        const current = await this.#store.readWork(id);
        const stamp = { at: this.#clock.now().toISOString(), client, reason };
        if (!current) {
          if (!purpose) LedgerError.invalid("purpose is required to create a work item");
          const item = WorkItem.create(id, { ...change, purpose }, stamp);
          await this.checkLinks(id, item.status, item.parent, item.replacedBy);
          await this.#store.createWork(item.toRecord());
          return { status: "created" as const, work: item.toRecord() };
        }
        if (input.work_id === undefined) {
          // generated id: either a retried create (same key) or a random collision
          return key ? { status: "exists" as const, work: current.record } : null;
        }
        const before = WorkItem.from(current.record);
        const { item, changed } = before.update(change, stamp);
        if (changed.length === 0) return { status: "unchanged" as const, work: current.record };
        await this.checkLinks(id, item.status, item.parent, item.replacedBy, {
          parent: item.parent !== before.parent,
          replaced_by: item.replacedBy !== before.replacedBy,
        });
        const updated = item.toRecord();
        await this.#store.replaceWork(current, updated);
        // said right away, to the agent that just closed it
        const why = this.#freshness.reason(updated);
        return { status: "updated" as const, work: updated, changed: changed.map((c) => c.field), ...(why ? { needs_update: why } : {}) };
      });
      if (outcome) return { ...outcome, work: Briefs.work(outcome.work) };
    }
    throw new LedgerError("busy", "could not allocate a work id");
  }

  private optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
    return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
  }

  /**
   * Links between work items: the target exists, is not the item itself, and following the links from it
   * never comes back (no cycles). replaced_by is only for a dropped work. Only links being set now are
   * checked against the other records, so an old hand edit elsewhere does not block unrelated updates.
   */
  private async checkLinks(id: string, status: WorkStatus, parent: string, replacedBy: string, changed = { parent: true, replaced_by: true }) {
    if (replacedBy && status !== "dropped") {
      LedgerError.invalid(`replaced_by is for a dropped work item (status is ${status}); set status "dropped" with a reason, or clear replaced_by with ""`);
    }
    const links = [
      ["parent", parent, changed.parent],
      ["replaced_by", replacedBy, changed.replaced_by],
    ] as const;
    if (!links.some(([, target, isNew]) => target && isNew)) return;
    const { work } = await this.#store.load();
    for (const [field, target, isNew] of links) {
      if (!target || !isNew) continue;
      if (target === id) LedgerError.invalid(`a work item cannot be its own ${field}`);
      if (!work.has(target)) throw new LedgerError("unknown_work", `${field}: no work item "${target}"`);
      const path = [id, target];
      const seen = new Set(path);
      for (let next = work.get(target)![field]; next; next = work.get(next)?.[field] ?? "") {
        path.push(next);
        if (next === id) LedgerError.invalid(`${field} "${target}" would make a cycle: ${path.join(" → ")}`);
        if (seen.has(next)) break; // an existing cycle among other records (doctor reports it)
        seen.add(next);
      }
    }
  }
}
