// One record in full, for whoever wants to know what a point on the map was. A decision: its choice, reason,
// alternatives, files, who decided with the evidence behind it, and where it sits in its chain of replacements. A
// work: its state and how it got there. The map and search show a line per record; this is the rest of it.

import { Briefs } from "../briefs.ts";
import { LedgerError } from "../errors.ts";
import { WRITE_LIMITS } from "../fields.ts";
import { localIso } from "../graph.ts";
import { isSafeId } from "../ids.ts";
import type { DecisionRecord, Provenance, WorkRecord } from "../domain/records.ts";
import type { ProvenanceJudge } from "../provenance.ts";
import type { SnapshotReader } from "../store/record-store.ts";
import { safeQuote } from "../text.ts";

/** How many history entries and decisions in force of a work are shown, newest kept. */
const HISTORY_SHOWN = 20;
const DECISIONS_SHOWN = 20;
/** How many replacements on each side of the opened decision are shown. */
const CHAIN_EACH_SIDE = 10;

export interface ChainLink {
  id: string;
  choice: string;
  status: "current" | "superseded";
  created_at: string;
}

export interface DecisionDetail {
  kind: "decision";
  id: string;
  work: string;
  choice: string;
  reason: string;
  /** why it replaced the one before it ("" for a first decision) */
  change_reason: string;
  alternatives: string[];
  refs: string[];
  decided_by: "user" | "agent";
  /** worked out again now, as everywhere else */
  provenance: Provenance;
  status: "current" | "superseded";
  created_at: string;
  client: string;
  evidence: Array<{ client: string; session: string | null; message: string | null; quote: string }>;
  /** the replacements this decision belongs to, oldest first, itself included (up to 10 on each side) */
  chain: ChainLink[];
  /** replacements beyond those shown, before and after it */
  chain_omitted: { before: number; after: number };
}

export interface WorkDetail {
  kind: "work";
  id: string;
  purpose: string;
  status: WorkRecord["status"];
  next_action: string;
  waiting_on_user: string;
  parent: string;
  replaced_by: string;
  created_at: string;
  updated_at: string;
  /** the newest changes, oldest first, with why */
  history: Array<{ at: string; field: string; from: string; to: string; reason: string }>;
  history_omitted: number;
  /** its decisions in force, newest first */
  decisions: Array<{ id: string; choice: string; provenance: Provenance }>;
  decisions_omitted: number;
}

export type RecordDetailResult = DecisionDetail | WorkDetail;

/** Which kind of record an id names, when a work and a decision could share it. */
export type RecordKind = "decision" | "work";

export class RecordDetail {
  readonly #store: SnapshotReader;
  readonly #provenance: ProvenanceJudge;

  constructor(store: SnapshotReader, provenance: ProvenanceJudge) {
    this.#store = store;
    this.#provenance = provenance;
  }

  /** How many decisions there are by provenance, over every readable decision (it may read session logs). */
  async provenanceCounts(): Promise<Record<string, number>> {
    const snap = await this.#store.load();
    const reading = this.#provenance.reading();
    const counts: Record<string, number> = {};
    for (const d of snap.decisions.values()) {
      const p = await reading.of(d);
      counts[p] = (counts[p] ?? 0) + 1;
    }
    return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))); // the same order every run
  }

  /**
   * The decision or work with this id, or null when there is none. A work and a decision can share an id (a work may
   * be named anything): then `kind` says which, and without it the answer is refused rather than guessed.
   */
  async show(id: string, kind?: RecordKind): Promise<RecordDetailResult | null> {
    if (!isSafeId(id)) LedgerError.invalid("id is not a valid id");
    const snap = await this.#store.load();
    const reading = this.#provenance.reading();
    const d = kind === "work" ? undefined : snap.decisions.get(id);
    if (d && kind === undefined && snap.work.has(id)) LedgerError.invalid(`both a work and a decision have id ${id}; say which (kind "work" or "decision")`);
    if (d) {
      const isCurrent = (x: DecisionRecord) => !(snap.successor.has(x.id) || x.status === "superseded");
      const link = (x: DecisionRecord): ChainLink => ({ id: x.id, choice: Briefs.clip(x.choice, WRITE_LIMITS.choice), status: isCurrent(x) ? "current" : "superseded", created_at: localIso(x.created_at) });
      // walk back through what it replaced, then forward through what replaced it, both over the store's resolved
      // links (either side of a link may be the one written); a hand-made loop stops
      const before = new Map([...snap.successor].map(([old, next]) => [next, old]));
      const prev = (x: DecisionRecord) => snap.decisions.get(before.get(x.id) ?? x.supersedes);
      const next = (x: DecisionRecord) => snap.decisions.get(snap.successor.get(x.id) ?? x.superseded_by);
      const older: DecisionRecord[] = [];
      const newer: DecisionRecord[] = [];
      const seen = new Set([d.id]);
      for (let x = prev(d); x && !seen.has(x.id); x = prev(x)) (seen.add(x.id), older.unshift(x));
      for (let x = next(d); x && !seen.has(x.id); x = next(x)) (seen.add(x.id), newer.push(x));
      const chain: ChainLink[] = [...older.slice(-CHAIN_EACH_SIDE), d, ...newer.slice(0, CHAIN_EACH_SIDE)].map(link);
      const chain_omitted = { before: Math.max(0, older.length - CHAIN_EACH_SIDE), after: Math.max(0, newer.length - CHAIN_EACH_SIDE) };
      return {
        kind: "decision",
        id: d.id,
        work: d.work,
        choice: Briefs.clip(d.choice, WRITE_LIMITS.choice),
        reason: Briefs.clip(d.reason, WRITE_LIMITS.reason),
        change_reason: Briefs.clip(d.change_reason, WRITE_LIMITS.change_reason),
        alternatives: d.alternatives.slice(0, 10).map((a) => Briefs.clip(a, WRITE_LIMITS.item)),
        refs: d.refs.slice(0, 20).map((r) => Briefs.clip(r, WRITE_LIMITS.ref)),
        decided_by: d.decided_by,
        provenance: await reading.of(d),
        status: isCurrent(d) ? "current" : "superseded",
        created_at: localIso(d.created_at),
        client: d.client,
        evidence: d.evidence.slice(0, 5).map((e) => ({ client: e.client, session: e.session || null, message: e.message || null, quote: safeQuote(e.quote) })),
        chain,
        chain_omitted,
      };
    }
    const w = kind === "decision" ? undefined : snap.work.get(id);
    if (!w) return null;
    const history = w.history.slice(-HISTORY_SHOWN).map((h) => ({ at: localIso(h.at), field: h.field, from: Briefs.clip(h.from, WRITE_LIMITS.item), to: Briefs.clip(h.to, WRITE_LIMITS.item), reason: Briefs.clip(h.reason, WRITE_LIMITS.status_reason) }));
    // the newest in force, and provenance (which may read session logs) worked out only for those shown
    const inForce = [...snap.decisions.values()].filter((x) => x.work === w.id && !snap.successor.has(x.id) && x.status !== "superseded").sort((a, b) => b.created_at.localeCompare(a.created_at));
    const decisions: WorkDetail["decisions"] = await Promise.all(inForce.slice(0, DECISIONS_SHOWN).map(async (x) => ({ id: x.id, choice: Briefs.clip(x.choice, WRITE_LIMITS.choice), provenance: await reading.of(x) })));
    return {
      kind: "work",
      id: w.id,
      purpose: Briefs.clip(w.purpose, WRITE_LIMITS.purpose),
      status: w.status,
      next_action: Briefs.clip(w.next_action, WRITE_LIMITS.next_action),
      waiting_on_user: Briefs.clip(w.waiting_on_user, WRITE_LIMITS.waiting_on_user),
      parent: w.parent,
      replaced_by: w.replaced_by,
      created_at: localIso(w.created_at),
      updated_at: localIso(w.updated_at),
      history,
      history_omitted: Math.max(0, w.history.length - HISTORY_SHOWN),
      decisions,
      decisions_omitted: Math.max(0, inForce.length - DECISIONS_SHOWN),
    };
  }
}
