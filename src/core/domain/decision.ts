// One decision and what its "who decided" claim rests on. A Decision is written once; superseding writes a new
// one that names the old, and the old is only marked. The seal catches hand edits of the provenance fields.

import { createHash } from "node:crypto";
import type { DecisionRecord, Provenance } from "./records.ts";

export class Decision {
  readonly #record: DecisionRecord;

  private constructor(record: DecisionRecord) {
    this.#record = record;
  }

  /** The decision a stored record describes; the record is copied, so the caller's object stays theirs. */
  static from(record: DecisionRecord): Decision {
    return new Decision(Decision.copy(record));
  }

  /** A new current decision, sealed. */
  static create(fields: Omit<DecisionRecord, "status" | "superseded_by" | "seal">): Decision {
    const record: DecisionRecord = Decision.copy({ ...fields, status: "current", superseded_by: "", seal: "" });
    record.seal = Decision.sealOf(record);
    return new Decision(record);
  }

  /**
   * Integrity seal over what the "who decided" claim rests on: the decision's identity, choice,
   * decided_by and evidence. Free text such as the reason is left out, so it stays freely editable.
   * It is a checksum, not a signature: it catches hand edits, not someone who recomputes it.
   */
  static sealOf(d: Pick<DecisionRecord, "id" | "work" | "choice" | "decided_by" | "evidence">): string {
    const body = JSON.stringify([
      d.id,
      d.work,
      d.choice,
      d.decided_by,
      d.evidence.map((e) => [e.client, e.session, e.message, e.role, e.quote, e.verified, e.via, e.text_hash]),
    ]);
    return `v1:${createHash("sha256").update(body).digest("hex").slice(0, 32)}`;
  }

  get id(): string {
    return this.#record.id;
  }
  get byUser(): boolean {
    return this.#record.decided_by === "user";
  }

  /** The seal still matches the provenance fields. */
  get sealIntact(): boolean {
    return !!this.#record.seal && this.#record.seal === Decision.sealOf(this.#record);
  }

  toRecord(): DecisionRecord {
    return Decision.copy(this.#record);
  }

  private static copy(record: DecisionRecord): DecisionRecord {
    return { ...record, evidence: record.evidence.map((e) => ({ ...e })), alternatives: [...record.alternatives], refs: [...record.refs] };
  }

  /** Label for a decision that was just written and checked (reads re-check against the logs, see ProvenanceJudge). */
  writtenProvenance(): Provenance {
    const d = this.#record;
    if (d.decided_by === "agent") return "agent";
    if (d.evidence.some((e) => e.verified && (e.client === "claude-code" || e.client === "codex"))) return "user·log";
    if (d.evidence.some((e) => e.verified && e.client === "manual" && e.via === "cli")) return "user·manual";
    return "user·unverified";
  }
}
