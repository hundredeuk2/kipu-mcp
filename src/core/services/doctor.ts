// doctor: report malformed files, broken links, records that are no longer true, half-finished supersedes,
// broken seals and dead locks; with `fix`, repair what is safe (finish supersedes, ignore local settings, clear
// dead locks). Nothing else is changed.

import { STORE_DIR } from "../../name.ts";
import type { ScopeSource } from "../clock.ts";
import { Decision } from "../domain/decision.ts";
import type { FreshnessPolicy } from "../freshness.ts";
import { safeLinks } from "../graph.ts";
import { LOCAL_CONFIG_FILE } from "../scope.ts";
import type { DecisionWriter, SnapshotReader, StoreHousekeeping } from "../store/record-store.ts";
import { truncate } from "../text.ts";

export class Doctor {
  readonly #store: SnapshotReader & DecisionWriter & StoreHousekeeping;
  readonly #freshness: FreshnessPolicy;
  readonly #scopes: ScopeSource;

  constructor(store: SnapshotReader & DecisionWriter & StoreHousekeeping, freshness: FreshnessPolicy, scopes: ScopeSource) {
    this.#store = store;
    this.#freshness = freshness;
    this.#scopes = scopes;
  }

  async run(fix: boolean) {
    const store = this.#store;
    const snap = await store.load();
    const issues: string[] = [...snap.warnings];
    let fixed = 0;
    for (const field of ["parent", "replaced_by"] as const) issues.push(...safeLinks(snap.work, field).issues);
    for (const n of this.#freshness.list(snap.work.values())) issues.push(`work/${n.work}.md: ${n.reason}`);
    const { problem } = this.#scopes.scope();
    if (problem) issues.push(`${problem} — no log message counts as the user's until it is fixed`);
    if (await store.localConfigUnignored()) {
      if (fix) {
        await store.init();
        fixed++;
      } else issues.push(`${LOCAL_CONFIG_FILE} is not in ${STORE_DIR}/.gitignore (doctor --fix adds it)`);
    }
    for (const d of snap.decisions.values()) {
      if (d.supersedes) {
        const old = snap.decisions.get(d.supersedes);
        if (!old) issues.push(`decisions/${d.id}.md: supersedes missing decision ${d.supersedes}`);
        else if (old.status !== "superseded" || old.superseded_by !== d.id) {
          issues.push(`decisions/${old.id}.md: not yet marked superseded by ${d.id}`);
          if (fix) {
            await store.init();
            await store.lock(`decision-${old.id}`, () => store.markSuperseded(old.id, d.id));
            fixed++;
          }
        }
      }
      if (d.superseded_by && !snap.decisions.has(d.superseded_by)) issues.push(`decisions/${d.id}.md: superseded_by missing decision ${d.superseded_by}`);
      if (!snap.work.has(d.work)) issues.push(`decisions/${d.id}.md: work item ${d.work} not found`);
      if (d.decided_by === "user" && !Decision.from(d).sealIntact) issues.push(`decisions/${d.id}.md: provenance seal does not match (edited by hand?) — shown as user·unverified`);
    }
    for (const lock of await store.locks(fix)) {
      if (lock.state === "cleared") fixed++;
      else issues.push(`locks/${lock.name}: held by a ${lock.state} owner${!fix && lock.state === "dead" ? " (doctor --fix removes it)" : ""}`);
    }
    return { issues: issues.map((i) => truncate(i, 300)), fixed };
  }
}
