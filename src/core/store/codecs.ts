// The Markdown form of each record: frontmatter plus a body. Readers validate; anything off is a RecordError,
// and the store skips that file with a warning. One codec per record kind over a shared field reader.

import { type Frontmatter, type FmMap, formatDocument } from "../frontmatter.ts";
import { isSafeId } from "../ids.ts";
import { WORK_STATUSES, type DecisionRecord, type EvidenceRecord, type WorkRecord, type WorkStatus } from "../domain/records.ts";

export class RecordError extends Error {}

/** Reads one record kind from a parsed document and writes it back. */
export abstract class RecordCodec<T> {
  abstract decode(fm: Frontmatter, body: string, fileId: string): T;
  abstract encode(record: T): { fm: Frontmatter; body: string };

  encodeDocument(record: T): string {
    const { fm, body } = this.encode(record);
    return formatDocument(fm, body);
  }

  protected scalar(fm: Frontmatter, key: string, required = false): string {
    const v = fm[key];
    if (v === undefined || v === "") {
      if (required) throw new RecordError(`missing ${key}`);
      return "";
    }
    if (typeof v !== "string") throw new RecordError(`${key} must be a single value`);
    return v;
  }

  protected list(fm: Frontmatter, key: string): string[] {
    const v = fm[key];
    if (v === undefined || v === "") return [];
    if (typeof v === "string") return [v];
    if (v.every((x) => typeof x === "string")) return v as string[];
    throw new RecordError(`${key} must be a list of plain values`);
  }

  protected maps(fm: Frontmatter, key: string): FmMap[] {
    const v = fm[key];
    if (v === undefined || v === "") return [];
    if (typeof v === "string" || !v.every((x) => typeof x !== "string")) throw new RecordError(`${key} must be a list of key/value items`);
    return v as FmMap[];
  }

  protected idMatches(fm: Frontmatter, fileId: string): string {
    const id = this.scalar(fm, "id", true);
    if (id !== fileId) throw new RecordError(`id "${id}" does not match file name`);
    return id;
  }

  protected idRef(ref: string): string {
    if (ref && !isSafeId(ref)) throw new RecordError(`bad id reference "${ref}"`);
    return ref;
  }
}

export class WorkCodec extends RecordCodec<WorkRecord> {
  decode(fm: Frontmatter, _body: string, fileId: string): WorkRecord {
    const id = this.idMatches(fm, fileId);
    const status = this.scalar(fm, "status", true);
    if (!(WORK_STATUSES as readonly string[]).includes(status)) throw new RecordError(`unknown status "${status}"`);
    // records written before goal links have neither key: a top-level work, not replaced
    return {
      id,
      purpose: this.scalar(fm, "purpose", true),
      status: status as WorkStatus,
      next_action: this.scalar(fm, "next_action"),
      waiting_on_user: this.scalar(fm, "waiting_on_user"),
      parent: this.idRef(this.scalar(fm, "parent")),
      replaced_by: this.idRef(this.scalar(fm, "replaced_by")),
      top_level: this.scalar(fm, "top_level") === "true",
      created_at: this.scalar(fm, "created_at", true),
      updated_at: this.scalar(fm, "updated_at") || this.scalar(fm, "created_at"),
      client: this.scalar(fm, "client"),
      history: this.maps(fm, "history").map((h) => ({
        at: h.at ?? "",
        client: h.client ?? "",
        field: h.field ?? "",
        from: h.from ?? "",
        to: h.to ?? "",
        reason: h.reason ?? "",
      })),
    };
  }

  encode(w: WorkRecord): { fm: Frontmatter; body: string } {
    const fm: Frontmatter = {
      id: w.id,
      purpose: w.purpose,
      status: w.status,
      next_action: w.next_action,
      // written only while set: a record that never waited keeps its old shape
      ...(w.waiting_on_user ? { waiting_on_user: w.waiting_on_user } : {}),
      // always written, so that clearing one replaces the key kept from the old frontmatter
      parent: w.parent,
      replaced_by: w.replaced_by,
      top_level: w.top_level ? "true" : "false",
      created_at: w.created_at,
      updated_at: w.updated_at,
      client: w.client,
      history: w.history.map((h) => ({ at: h.at, client: h.client, field: h.field, from: h.from, to: h.to, reason: h.reason })),
    };
    return { fm, body: "" };
  }
}

const SECTION = /^##[ \t]+(.+?)[ \t]*$/gm;

export class DecisionCodec extends RecordCodec<DecisionRecord> {
  decode(fm: Frontmatter, body: string, fileId: string): DecisionRecord {
    const id = this.idMatches(fm, fileId);
    const status = this.scalar(fm, "status", true);
    if (status !== "current" && status !== "superseded") throw new RecordError(`unknown status "${status}"`);
    const decidedBy = this.scalar(fm, "decided_by", true);
    if (decidedBy !== "user" && decidedBy !== "agent") throw new RecordError(`decided_by must be user or agent, got "${decidedBy}"`);
    const secs = this.sections(body);
    return {
      id,
      work: this.idRef(this.scalar(fm, "work", true)),
      status,
      choice: this.scalar(fm, "choice", true),
      decided_by: decidedBy,
      alternatives: this.list(fm, "alternatives"),
      refs: this.list(fm, "refs"),
      supersedes: this.idRef(this.scalar(fm, "supersedes")),
      superseded_by: this.idRef(this.scalar(fm, "superseded_by")),
      evidence: this.maps(fm, "evidence").map((e) => ({
        client: e.client ?? "",
        session: e.session ?? "",
        message: e.message ?? "",
        role: e.role ?? "",
        quote: e.quote ?? "",
        verified: e.verified === "true",
        checked_at: e.checked_at ?? "",
        via: e.via ?? "",
        text_hash: e.text_hash ?? "",
      })),
      created_at: this.scalar(fm, "created_at", true),
      client: this.scalar(fm, "client"),
      request_key: this.scalar(fm, "request_key"),
      seal: this.scalar(fm, "seal"),
      reason: secs.size === 0 ? body.trim() : (secs.get("reason") ?? ""),
      change_reason: secs.get("change reason") ?? "",
    };
  }

  encode(d: DecisionRecord): { fm: Frontmatter; body: string } {
    const fm: Frontmatter = {
      id: d.id,
      work: d.work,
      status: d.status,
      choice: d.choice,
      decided_by: d.decided_by,
      alternatives: d.alternatives,
      refs: d.refs,
      supersedes: d.supersedes,
      superseded_by: d.superseded_by,
      evidence: d.evidence.map((e) => this.evidenceMap(e)),
      created_at: d.created_at,
      client: d.client,
      request_key: d.request_key,
      seal: d.seal,
    };
    let body = `## Reason\n\n${d.reason}\n`;
    if (d.change_reason) body += `\n## Change reason\n\n${d.change_reason}\n`;
    return { fm, body };
  }

  private sections(body: string): Map<string, string> {
    const out = new Map<string, string>();
    const heads = [...body.matchAll(SECTION)];
    heads.forEach((m, i) => {
      const start = m.index! + m[0].length;
      const end = i + 1 < heads.length ? heads[i + 1]!.index! : body.length;
      out.set(m[1]!.toLowerCase(), body.slice(start, end).trim());
    });
    return out;
  }

  private evidenceMap(e: EvidenceRecord): FmMap {
    const m: FmMap = { client: e.client };
    if (e.session) m.session = e.session;
    if (e.message) m.message = e.message;
    if (e.role) m.role = e.role;
    m.quote = e.quote;
    m.verified = e.verified ? "true" : "false";
    if (e.via) m.via = e.via;
    if (e.text_hash) m.text_hash = e.text_hash;
    m.checked_at = e.checked_at;
    return m;
  }
}
