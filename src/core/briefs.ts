// What a read answer may hold: capped fields (files can be edited by hand to any length) and the short shape of a
// record in a list. Every read path uses these, so a cap is changed in one place.

import type { DecisionRecord, Provenance, WorkRecord } from "./domain/records.ts";
import { oneLine, truncate } from "./text.ts";

export const READ_LIMITS = {
  purpose: 300,
  next_action: 300,
  choice: 200,
  reason: 160,
  brief: 120,
  status: 20,
  stamp: 40,
  id: 64,
  resumeTotal: 6000,
  searchTotal: 8000,
};

export class Briefs {
  /** one line, at most `max` characters, "…" when cut */
  static clip(text: string, max: number): string {
    return truncate(oneLine(text), max);
  }

  /** Longest prefix of `items` whose wrapped JSON stays within `maxChars` (always at least one item). */
  static fit<T, W>(items: T[], maxChars: number, wrap: (list: T[]) => W): T[] {
    let n = items.length;
    while (n > 1 && JSON.stringify(wrap(items.slice(0, n))).length > maxChars) n--;
    return items.slice(0, n);
  }

  static work(w: WorkRecord) {
    const clip = Briefs.clip;
    return {
      kind: "work" as const,
      id: w.id,
      purpose: clip(w.purpose, 160),
      status: w.status,
      next_action: clip(w.next_action, 160),
      ...(w.waiting_on_user ? { waiting_on_user: clip(w.waiting_on_user, 160) } : {}),
      ...(w.parent ? { parent: w.parent } : {}),
      ...(w.replaced_by ? { replaced_by: w.replaced_by } : {}),
      updated_at: clip(w.updated_at, READ_LIMITS.stamp),
    };
  }

  static decision(d: DecisionRecord, status: "current" | "superseded", provenance: Provenance, successor?: string) {
    const clip = Briefs.clip;
    const by = d.superseded_by || successor || "";
    return {
      kind: "decision" as const,
      id: d.id,
      work: d.work,
      choice: clip(d.choice, READ_LIMITS.brief),
      status,
      decided_by: d.decided_by,
      provenance,
      ...(d.supersedes ? { supersedes: d.supersedes } : {}),
      ...(by ? { superseded_by: by } : {}),
      created_at: clip(d.created_at, READ_LIMITS.stamp),
    };
  }
}
