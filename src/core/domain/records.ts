// The ledger's two kinds of record as plain data: what a file holds and what a reader gets.
// Behaviour lives on WorkItem and Decision; the Markdown form lives in store/codecs.ts.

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

export type Provenance = "agent" | "user·log" | "user·manual" | "user·unconfirmed" | "user·unverified";
