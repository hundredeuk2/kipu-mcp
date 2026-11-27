// Record shapes and their Markdown form. Readers validate; anything off is skipped with a warning.

import { createHash } from "node:crypto";
import { type Frontmatter, type FmMap, formatDocument } from "./frontmatter.ts";
import { isSafeId } from "./ids.ts";

export const WORK_STATUSES = ["active", "paused", "blocked", "done", "dropped"] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];
/** statuses that count as "in progress" for resume and the session-start hook */
export const OPEN_STATUSES: ReadonlySet<string> = new Set(["active", "blocked"]);
/** statuses that drop out of the default (current) search */
export const CLOSED_STATUSES: ReadonlySet<string> = new Set(["done", "dropped"]);

export interface HistoryEntry {
  at: string;
  client: string;
  field: string;
  from: string;
  to: string;
  reason: string;
}

export interface WorkRecord {
  id: string;
  purpose: string;
  status: WorkStatus;
  next_action: string;
  /** what this work waits for the person to decide or approve, "" for nothing */
  waiting_on_user: string;
  /** the goal this work serves (a work id), "" for a top-level work */
  parent: string;
  /** the work that took over when this one was dropped (a work id), "" for none */
  replaced_by: string;
  /** a person said this work has no goal above it (otherwise a missing parent only means "not recorded") */
  top_level: boolean;
  created_at: string;
  updated_at: string;
  client: string;
  history: HistoryEntry[];
}

export interface EvidenceRecord {
  client: string;
  session: string;
  message: string;
  role: string;
  quote: string;
  verified: boolean;
  checked_at: string;
  via: string;
  /** hash of the cited message's masked, normalized text when it was checked (textHash) */
  text_hash: string;
}

export interface DecisionRecord {
  id: string;
  work: string;
  status: "current" | "superseded";
  choice: string;
  decided_by: "user" | "agent";
  alternatives: string[];
  refs: string[];
  supersedes: string;
  superseded_by: string;
  evidence: EvidenceRecord[];
  created_at: string;
  client: string;
  request_key: string;
  /** sealOf() at write time; a hand edit of the provenance-bearing fields breaks it */
  seal: string;
  reason: string;
  change_reason: string;
}

export class RecordError extends Error {}

const s = (fm: Frontmatter, key: string, required = false): string => {
  const v = fm[key];
  if (v === undefined || v === "") {
    if (required) throw new RecordError(`missing ${key}`);
    return "";
  }
  if (typeof v !== "string") throw new RecordError(`${key} must be a single value`);
  return v;
};

const list = (fm: Frontmatter, key: string): string[] => {
  const v = fm[key];
  if (v === undefined || v === "") return [];
  if (typeof v === "string") return [v];
  if (v.every((x) => typeof x === "string")) return v as string[];
  throw new RecordError(`${key} must be a list of plain values`);
};

const maps = (fm: Frontmatter, key: string): FmMap[] => {
  const v = fm[key];
  if (v === undefined || v === "") return [];
  if (typeof v === "string" || !v.every((x) => typeof x !== "string")) throw new RecordError(`${key} must be a list of key/value items`);
  return v as FmMap[];
};

export function workFromDoc(fm: Frontmatter, fileId: string): WorkRecord {
  const id = s(fm, "id", true);
  if (id !== fileId) throw new RecordError(`id "${id}" does not match file name`);
  const status = s(fm, "status", true);
  if (!(WORK_STATUSES as readonly string[]).includes(status)) throw new RecordError(`unknown status "${status}"`);
  // records written before 197 have neither key: a top-level work, not replaced
  const parent = s(fm, "parent");
  const replacedBy = s(fm, "replaced_by");
  for (const ref of [parent, replacedBy]) if (ref && !isSafeId(ref)) throw new RecordError(`bad id reference "${ref}"`);
  return {
    id,
    purpose: s(fm, "purpose", true),
    status: status as WorkStatus,
    next_action: s(fm, "next_action"),
    waiting_on_user: s(fm, "waiting_on_user"),
    parent,
    replaced_by: replacedBy,
    top_level: s(fm, "top_level") === "true",
    created_at: s(fm, "created_at", true),
    updated_at: s(fm, "updated_at") || s(fm, "created_at"),
    client: s(fm, "client"),
    history: maps(fm, "history").map((h) => ({
      at: h.at ?? "",
      client: h.client ?? "",
      field: h.field ?? "",
      from: h.from ?? "",
      to: h.to ?? "",
      reason: h.reason ?? "",
    })),
  };
}

export function workToFrontmatter(w: WorkRecord): Frontmatter {
  return {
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
}

// ── decisions ──

const SECTION = /^##[ \t]+(.+?)[ \t]*$/gm;

function sections(body: string): Map<string, string> {
  const out = new Map<string, string>();
  const heads = [...body.matchAll(SECTION)];
  heads.forEach((m, i) => {
    const start = m.index! + m[0].length;
    const end = i + 1 < heads.length ? heads[i + 1]!.index! : body.length;
    out.set(m[1]!.toLowerCase(), body.slice(start, end).trim());
  });
  return out;
}

export function decisionFromDoc(fm: Frontmatter, body: string, fileId: string): DecisionRecord {
  const id = s(fm, "id", true);
  if (id !== fileId) throw new RecordError(`id "${id}" does not match file name`);
  const status = s(fm, "status", true);
  if (status !== "current" && status !== "superseded") throw new RecordError(`unknown status "${status}"`);
  const decidedBy = s(fm, "decided_by", true);
  if (decidedBy !== "user" && decidedBy !== "agent") throw new RecordError(`decided_by must be user or agent, got "${decidedBy}"`);
  const work = s(fm, "work", true);
  const supersedes = s(fm, "supersedes");
  const supersededBy = s(fm, "superseded_by");
  for (const ref of [work, supersedes, supersededBy]) if (ref && !isSafeId(ref)) throw new RecordError(`bad id reference "${ref}"`);
  const secs = sections(body);
  return {
    id,
    work,
    status,
    choice: s(fm, "choice", true),
    decided_by: decidedBy,
    alternatives: list(fm, "alternatives"),
    refs: list(fm, "refs"),
    supersedes,
    superseded_by: supersededBy,
    evidence: maps(fm, "evidence").map((e) => ({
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
    created_at: s(fm, "created_at", true),
    client: s(fm, "client"),
    request_key: s(fm, "request_key"),
    seal: s(fm, "seal"),
    reason: secs.size === 0 ? body.trim() : (secs.get("reason") ?? ""),
    change_reason: secs.get("change reason") ?? "",
  };
}

function evidenceToMap(e: EvidenceRecord): FmMap {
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

export function decisionToMarkdown(d: DecisionRecord): string {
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
    evidence: d.evidence.map(evidenceToMap),
    created_at: d.created_at,
    client: d.client,
    request_key: d.request_key,
    seal: d.seal,
  };
  let body = `## Reason\n\n${d.reason}\n`;
  if (d.change_reason) body += `\n## Change reason\n\n${d.change_reason}\n`;
  return formatDocument(fm, body);
}

export type Provenance = "agent" | "user·log" | "user·manual" | "user·unconfirmed" | "user·unverified";

/**
 * Integrity seal over what the "who decided" claim rests on: the decision's identity, choice,
 * decided_by and evidence. Free text such as the reason is left out, so it stays freely editable.
 * It is a checksum, not a signature: it catches hand edits, not someone who recomputes it.
 */
export function sealOf(d: Pick<DecisionRecord, "id" | "work" | "choice" | "decided_by" | "evidence">): string {
  const body = JSON.stringify([
    d.id,
    d.work,
    d.choice,
    d.decided_by,
    d.evidence.map((e) => [e.client, e.session, e.message, e.role, e.quote, e.verified, e.via, e.text_hash]),
  ]);
  return `v1:${createHash("sha256").update(body).digest("hex").slice(0, 32)}`;
}

/** Label for a decision that was just written and checked (reads re-check, see Ledger.provenanceOf). */
export function writtenProvenance(d: Pick<DecisionRecord, "decided_by" | "evidence">): Provenance {
  if (d.decided_by === "agent") return "agent";
  if (d.evidence.some((e) => e.verified && (e.client === "claude-code" || e.client === "codex"))) return "user·log";
  if (d.evidence.some((e) => e.verified && e.client === "manual" && e.via === "cli")) return "user·manual";
  return "user·unverified";
}
