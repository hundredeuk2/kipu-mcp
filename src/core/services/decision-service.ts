// record_decision and supersede_decision. A decision is written once; superseding writes the new decision first
// (with `supersedes: <old>`, the commit point) and marks the old one second. If a crash lands in between, readers
// already treat the old decision as superseded (the link wins), and the next supersede/doctor repairs the file.

import type { Clock } from "../clock.ts";
import { Briefs } from "../briefs.ts";
import { LedgerError } from "../errors.ts";
import { FieldRules } from "../fields.ts";
import { ExistsError } from "../fsutil.ts";
import { isSafeId, keyedId, keyHash, randomId } from "../ids.ts";
import { Decision } from "../domain/decision.ts";
import type { EvidenceRecord } from "../domain/records.ts";
import { EvidenceResolver, type EvidenceInput, type WriteOptions } from "../provenance.ts";
import type { DecisionReader, DecisionWriter, SnapshotReader, StoreHousekeeping, WorkReader } from "../store/record-store.ts";

export interface DecisionInput {
  work_id: string;
  choice: string;
  reason: string;
  alternatives?: string[];
  refs?: string[];
  decided_by: string;
  evidence?: EvidenceInput[];
  request_key?: string;
}

export interface SupersedeInput extends Omit<DecisionInput, "work_id"> {
  old_id: string;
  change_reason: string;
  work_id?: string;
}

type DecisionStore = DecisionReader & DecisionWriter & WorkReader & SnapshotReader & StoreHousekeeping;

export class DecisionService {
  readonly #store: DecisionStore;
  readonly #fields: FieldRules;
  readonly #evidence: EvidenceResolver;
  readonly #clock: Clock;

  constructor(store: DecisionStore, fields: FieldRules, evidence: EvidenceResolver, clock: Clock) {
    this.#store = store;
    this.#fields = fields;
    this.#evidence = evidence;
    this.#clock = clock;
  }

  async record(input: DecisionInput, client: string, opts: WriteOptions = {}) {
    this.validate(input);
    if (typeof input.work_id !== "string") LedgerError.invalid("work_id is required");
    await this.requireWork(input.work_id);
    await this.#store.init();
    const key = input.request_key;
    if (key) {
      const existing = await this.#store.readDecision(keyedId("d", key));
      if (existing) return { status: "exists" as const, decision: this.brief(existing.record) };
    }
    const evidence = await this.#evidence.resolve(input.evidence, opts);
    EvidenceResolver.requireProvenance(input.decided_by, evidence);
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = key ? keyedId("d", key) : randomId("d");
      const d = this.build(id, input, evidence.map(EvidenceResolver.stored), client, {});
      try {
        await this.#store.createDecision(d.toRecord());
        return { status: "recorded" as const, decision: Briefs.decision(d.toRecord(), "current", d.writtenProvenance()), evidence: evidence.map(EvidenceResolver.brief) };
      } catch (error) {
        if (!(error instanceof ExistsError)) throw error;
        if (key) {
          const existing = await this.#store.readDecision(id);
          if (existing) return { status: "exists" as const, decision: this.brief(existing.record) };
        }
      }
    }
    throw new LedgerError("busy", "could not allocate a decision id");
  }

  async supersede(input: SupersedeInput, client: string, opts: WriteOptions = {}) {
    if (typeof input.old_id !== "string" || !isSafeId(input.old_id)) LedgerError.invalid("old_id is not a valid id");
    this.validate(input);
    const changeReason = this.#fields.text(input.change_reason, "change_reason", true);
    await this.#store.init();
    const oldId = input.old_id;
    return this.#store.lock(`decision-${oldId}`, async () => {
      const old = await this.#store.readDecision(oldId);
      if (!old) throw new LedgerError("unknown_decision", `no decision "${oldId}"`);
      const workId = input.work_id ?? old.record.work;
      await this.requireWork(workId);
      const key = input.request_key;
      if (key) {
        const existing = await this.#store.readDecision(keyedId("d", key));
        if (existing) {
          // retried call: finish the second half if the first attempt stopped after the commit point
          if (existing.record.supersedes === oldId) await this.#store.markSuperseded(oldId, existing.record.id);
          return { status: "exists" as const, decision: this.brief(existing.record) };
        }
      }
      const snap = await this.#store.load();
      const successor = snap.successor.get(oldId);
      if (old.record.status === "superseded" || successor) {
        if (successor && snap.decisions.get(successor)?.supersedes === oldId) await this.#store.markSuperseded(oldId, successor);
        throw new LedgerError("already_superseded", `decision ${oldId} is already superseded${successor ? ` by ${successor}` : ""}; supersede the current one instead`, { superseded_by: successor ?? "" });
      }
      const evidence = await this.#evidence.resolve(input.evidence, opts);
      EvidenceResolver.requireProvenance(input.decided_by, evidence);
      const full: DecisionInput = { ...input, work_id: workId };
      for (let attempt = 0; attempt < 5; attempt++) {
        const id = key ? keyedId("d", key) : randomId("d");
        const d = this.build(id, full, evidence.map(EvidenceResolver.stored), client, { supersedes: oldId, change_reason: changeReason });
        try {
          await this.#store.createDecision(d.toRecord()); // commit point
        } catch (error) {
          if (error instanceof ExistsError && !key) continue;
          throw error;
        }
        await this.#store.markSuperseded(oldId, id);
        return { status: "superseded" as const, old_id: oldId, decision: Briefs.decision(d.toRecord(), "current", d.writtenProvenance()), evidence: evidence.map(EvidenceResolver.brief) };
      }
      throw new LedgerError("busy", "could not allocate a decision id");
    });
  }

  private brief(record: Parameters<typeof Decision.from>[0]) {
    return Briefs.decision(record, record.status, Decision.from(record).writtenProvenance());
  }

  private build(id: string, input: DecisionInput, evidence: EvidenceRecord[], client: string, extra: { supersedes?: string; change_reason?: string }): Decision {
    const f = this.#fields;
    return Decision.create({
      id,
      work: input.work_id,
      choice: f.line(input.choice, "choice", true)!,
      decided_by: input.decided_by as "user" | "agent",
      alternatives: f.list(input.alternatives, "item", "alternatives", 10),
      refs: f.list(input.refs, "ref", "refs", 20),
      supersedes: extra.supersedes ?? "",
      evidence,
      created_at: this.#clock.now().toISOString(),
      client,
      request_key: input.request_key ? keyHash(input.request_key) : "",
      reason: f.text(input.reason, "reason", true),
      change_reason: extra.change_reason ?? "",
    });
  }

  private validate(input: Omit<DecisionInput, "work_id">) {
    const f = this.#fields;
    f.line(input.choice, "choice", true);
    f.text(input.reason, "reason", true);
    f.list(input.alternatives, "item", "alternatives", 10);
    f.list(input.refs, "ref", "refs", 20);
    f.line(input.request_key, "key");
    if (input.decided_by !== "user" && input.decided_by !== "agent") LedgerError.invalid("decided_by must be 'user' or 'agent'");
  }

  private async requireWork(id: string) {
    if (!isSafeId(id)) LedgerError.invalid("work_id is not a valid id");
    if (!(await this.#store.readWork(id))) throw new LedgerError("unknown_work", `no work item "${id}" — create it with set_work_context first`);
  }
}
