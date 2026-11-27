// search_records: current work items and decisions by words, file path or work id, newest first.

import { Briefs, READ_LIMITS } from "../briefs.ts";
import { LedgerError } from "../errors.ts";
import { isSafeId } from "../ids.ts";
import { CLOSED_STATUSES, type DecisionRecord, type WorkRecord } from "../domain/records.ts";
import type { ProvenanceJudge } from "../provenance.ts";
import type { SnapshotReader } from "../store/record-store.ts";
import { normalizeForMatch, truncate } from "../text.ts";

export interface SearchInput {
  query?: string;
  path?: string;
  work_id?: string;
  include_history?: boolean;
  kind?: "all" | "work" | "decision";
  limit?: number;
}

export class SearchService {
  readonly #store: SnapshotReader;
  readonly #provenance: ProvenanceJudge;

  constructor(store: SnapshotReader, provenance: ProvenanceJudge) {
    this.#store = store;
    this.#provenance = provenance;
  }

  async search(input: SearchInput) {
    const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 10)), 50);
    const kind = input.kind ?? "all";
    if (input.work_id !== undefined && !isSafeId(input.work_id)) LedgerError.invalid("work_id is not a valid id");
    const terms = normalizeForMatch(input.query ?? "").split(" ").filter(Boolean);
    const matches = (text: string) => {
      const hay = normalizeForMatch(text);
      return terms.every((t) => hay.includes(t));
    };
    const path = input.path ? input.path.replace(/^\.\//, "") : "";
    const snap = await this.#store.load();
    const hits: Array<{ at: string; d?: DecisionRecord; eff?: "current" | "superseded"; w?: WorkRecord }> = [];
    if (kind !== "work") {
      for (const d of snap.decisions.values()) {
        const eff = snap.successor.has(d.id) || d.status === "superseded" ? "superseded" : "current";
        if (!input.include_history && eff !== "current") continue;
        if (input.work_id && d.work !== input.work_id) continue;
        if (path && !d.refs.some((r) => r.startsWith(path) || path.startsWith(r))) continue;
        if (terms.length && !matches([d.choice, d.reason, d.change_reason, ...d.alternatives, ...d.refs, d.id].join(" "))) continue;
        hits.push({ at: d.created_at, d, eff });
      }
    }
    if (kind !== "decision" && !path) {
      for (const w of snap.work.values()) {
        if (!input.include_history && CLOSED_STATUSES.has(w.status)) continue;
        if (input.work_id && w.id !== input.work_id) continue;
        if (terms.length && !matches([w.purpose, w.next_action, w.waiting_on_user, w.status, w.id].join(" "))) continue;
        hits.push({ at: w.updated_at, w });
      }
    }
    hits.sort((a, b) => b.at.localeCompare(a.at));
    const reading = this.#provenance.reading();
    const items: Array<ReturnType<typeof Briefs.decision> | ReturnType<typeof Briefs.work>> = [];
    for (const h of hits.slice(0, limit)) {
      if (h.d) items.push(Briefs.decision(h.d, h.eff!, await reading.of(h.d), snap.successor.get(h.d.id)));
      else items.push(Briefs.work(h.w!));
    }
    const kept = Briefs.fit(items, READ_LIMITS.searchTotal, (list) => ({ items: list }));
    return {
      items: kept,
      total: hits.length,
      ...(kept.length < items.length ? { omitted_for_size: items.length - kept.length } : {}),
      ...(snap.warnings.length ? { warnings: snap.warnings.slice(0, 3).map((w) => truncate(w, 200)), skipped_files: snap.warnings.length } : {}),
    };
  }
}
