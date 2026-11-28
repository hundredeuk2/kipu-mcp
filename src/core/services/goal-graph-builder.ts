// The goal map's data (graph contract v1.1, graph.ts): works with their goal links, decisions with provenance,
// events oldest first, what the picture covers, and commits per day as a stand-in for unrecorded work. Never
// fails because git is missing or unreadable: `activity` is left out and `coverage` says why.

import { basename } from "node:path";
import type { Clock } from "../clock.ts";
import { Briefs } from "../briefs.ts";
import { readCommits, type CommitRead } from "../activity.ts";
import { WRITE_LIMITS } from "../fields.ts";
import type { FreshnessPolicy } from "../freshness.ts";
import type { ScopeSource } from "../clock.ts";
import type { Compaction } from "../logs/session-log.ts";
import type { SessionLogs } from "../logs/session-logs.ts";
import {
  activityByDay,
  isStoredTime,
  GOAL_GRAPH_MINOR,
  GOAL_GRAPH_VERSION,
  localIso,
  safeLinks,
  workEvents,
  type ActivityDay,
  type GoalGraph,
  type GraphCompaction,
  type GraphCoverage,
  type GraphDecision,
  type GraphEvent,
} from "../graph.ts";
import type { WorkRecord } from "../domain/records.ts";
import type { ProvenanceJudge } from "../provenance.ts";
import type { SnapshotReader } from "../store/record-store.ts";
import { safeQuote, truncate } from "../text.ts";

/** Size limits (the newest are kept; coverage.truncated counts the rest) and the activity window. */
export const GRAPH_LIMITS = { works: 500, decisions: 2000, events: 5000, activityDays: 30, compactions: 200 };

export interface GoalGraphOptions {
  limits?: Partial<typeof GRAPH_LIMITS>;
  /** false skips reading git (no `activity`, no coverage reason) */
  activity?: boolean;
  /** git executable; tests point it at a missing one */
  gitBin?: string;
  /** false skips reading the session logs for compactions */
  compactions?: boolean;
}

/** Commits since a time, for the activity strip. */
export interface CommitSource {
  read(since: Date, gitBin?: string): Promise<CommitRead>;
}

export class GitCommits implements CommitSource {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  read(since: Date, gitBin?: string): Promise<CommitRead> {
    return readCommits(this.#root, { since, ...(gitBin ? { gitBin } : {}) });
  }
}

/** Where this project's sessions were compacted since a time, with what each session wrote (any order). */
export interface CompactionSource {
  read(since: Date): Promise<Compaction[]>;
}

/** From the session logs; with human_session_paths set, only the person's own sessions (not agents it started). */
export class LogCompactions implements CompactionSource {
  readonly #logs: SessionLogs;
  readonly #scopes: ScopeSource;

  constructor(logs: SessionLogs, scopes: ScopeSource) {
    this.#logs = logs;
    this.#scopes = scopes;
  }

  read(since: Date): Promise<Compaction[]> {
    const scope = this.#scopes.scope();
    return this.#logs.compactions(scope, { since, humanOnly: scope.human !== null });
  }
}

export class GoalGraphBuilder {
  readonly #store: SnapshotReader & { readonly root: string };
  readonly #provenance: ProvenanceJudge;
  readonly #freshness: FreshnessPolicy;
  readonly #clock: Clock;
  readonly #commits: CommitSource;
  readonly #compactions: CompactionSource;

  constructor(store: SnapshotReader & { readonly root: string }, provenance: ProvenanceJudge, freshness: FreshnessPolicy, clock: Clock, commits: CommitSource, compactions: CompactionSource) {
    this.#store = store;
    this.#provenance = provenance;
    this.#freshness = freshness;
    this.#clock = clock;
    this.#commits = commits;
    this.#compactions = compactions;
  }

  async build(opts: GoalGraphOptions = {}): Promise<GoalGraph> {
    const limits = { ...GRAPH_LIMITS, ...opts.limits };
    const snap = await this.#store.load();

    // Times are never made up: a file whose own times cannot be read is left out with the reason, and a history
    // entry with an unreadable time is left out of events and freshness (counted per file).
    const skipped = [...snap.skipped];
    const entriesSkipped: Array<{ path: string; reason: string; count: number }> = [];
    const usable = new Map<string, WorkRecord>();
    for (const w of snap.work.values()) {
      const bad = (["created_at", "updated_at"] as const).filter((k) => !isStoredTime(w[k]));
      if (bad.length) {
        skipped.push({ path: `work/${w.id}.md`, reason: `unreadable time in ${bad.join(", ")}` });
        continue;
      }
      const history = w.history.filter((h) => isStoredTime(h.at));
      if (history.length < w.history.length) entriesSkipped.push({ path: `work/${w.id}.md`, reason: "history entries with an unreadable time", count: w.history.length - history.length });
      usable.set(w.id, { ...w, history });
    }
    const usableDecisions = [...snap.decisions.values()].filter((d) => {
      if (isStoredTime(d.created_at)) return true;
      skipped.push({ path: `decisions/${d.id}.md`, reason: "unreadable time in created_at" });
      return false;
    });

    const parents = safeLinks(usable, "parent").links;
    const replacements = safeLinks(usable, "replaced_by").links;
    const byTime = <T extends { created_at: string; id: string }>(a: T, b: T) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id);
    const allWorks = [...usable.values()].sort(byTime);
    const allDecisions = usableDecisions.sort(byTime);
    const events: Array<GraphEvent & { ms: number }> = allWorks.flatMap(workEvents);
    for (const d of allDecisions) {
      const old = d.supersedes ? snap.decisions.get(d.supersedes) : undefined;
      events.push({
        ms: Date.parse(d.created_at),
        at: localIso(d.created_at),
        kind: d.supersedes ? "decision_superseded" : "decision_recorded",
        work: d.work,
        ref: d.id,
        from: d.supersedes ? Briefs.clip(old?.choice ?? d.supersedes, WRITE_LIMITS.choice) : null,
        to: Briefs.clip(d.choice, WRITE_LIMITS.choice),
        reason: Briefs.clip(d.supersedes ? d.change_reason || d.reason : d.reason, WRITE_LIMITS.reason),
        client: d.client,
      });
    }
    // oldest first; the sort is stable, so equal times keep work-then-decision order
    events.sort((a, b) => a.ms - b.ms);
    // freshness comes from everything stored (created/updated times, every history field, every decision),
    // not only the exported events
    const lastEvent = new Map<string, number>();
    let firstRecord = Infinity;
    const touch = (work: string, at: string) => {
      const ms = Date.parse(at);
      lastEvent.set(work, Math.max(lastEvent.get(work) ?? -Infinity, ms));
      firstRecord = Math.min(firstRecord, ms);
    };
    for (const w of allWorks) for (const at of [w.created_at, w.updated_at, ...w.history.map((h) => h.at)]) touch(w.id, at);
    for (const d of allDecisions) touch(d.work, d.created_at);
    const lastRecord = Math.max(-Infinity, ...lastEvent.values());

    // size limits keep the newest; links into what was left out become null so a screen never follows them
    const works = allWorks.slice(-limits.works);
    const kept = new Set(works.map((w) => w.id));
    const decisions = allDecisions.slice(-limits.decisions);
    const keptEvents = events.slice(-limits.events);

    const reading = this.#provenance.reading();
    const graphDecisions: GraphDecision[] = [];
    for (const d of decisions) {
      const superseded = d.status === "superseded" || snap.successor.has(d.id);
      graphDecisions.push({
        id: d.id,
        work: d.work,
        choice: Briefs.clip(d.choice, WRITE_LIMITS.choice),
        reason: truncate(d.reason.trim(), WRITE_LIMITS.reason),
        decided_by: d.decided_by,
        provenance: await reading.of(d),
        status: superseded ? "superseded" : "current",
        supersedes: d.supersedes || null,
        superseded_by: d.superseded_by || snap.successor.get(d.id) || null,
        created_at: localIso(d.created_at),
        evidence: d.evidence.map((e) => ({ client: e.client, session: e.session || null, message: e.message || null, quote: safeQuote(e.quote) })),
        alternatives: d.alternatives.slice(0, 10).map((a) => Briefs.clip(a, WRITE_LIMITS.item)),
      });
    }

    // one moment for the whole graph: generated_at, the activity window and the compaction cutoff agree
    const now = this.#clock.now();
    const nowMs = now.getTime();
    const generatedAt = localIso(now);
    const coverage: GraphCoverage = {
      generated_at: generatedAt,
      last_record_at: Number.isFinite(lastRecord) ? localIso(new Date(lastRecord)) : null,
      ledger_started_at: Number.isFinite(firstRecord) ? localIso(new Date(firstRecord)) : null,
      files_read: allWorks.length + allDecisions.length,
      files_skipped: skipped.map((f) => ({ path: truncate(f.path, 120), reason: truncate(f.reason, 200) })),
      entries_skipped: entriesSkipped,
      truncated: { works: allWorks.length - works.length, decisions: allDecisions.length - decisions.length, events: events.length - keptEvents.length },
    };
    // git and the session logs are read side by side; neither can fail the graph
    const since = new Date(nowMs - limits.activityDays * 86_400_000);
    const [read, compacted] = await Promise.all([
      opts.activity !== false ? this.#commits.read(since, opts.gitBin).catch(() => ({ status: "unavailable" as const, reason: "git_failed" as const })) : null,
      // compactions while the ledger has existed: before it there is nothing on the map to mark
      opts.compactions !== false && Number.isFinite(firstRecord) ? this.#compactions.read(new Date(firstRecord)).catch(() => []) : [],
    ]);
    let activity: ActivityDay[] | undefined;
    if (read?.status === "ok") activity = activityByDay(read.commits, events, since);
    else if (read) coverage.activity_unavailable = read.reason;
    // a mark belongs on the lanes of what its session wrote; a session that wrote nothing here has no lane to mark
    const compactions: GraphCompaction[] = [];
    for (const c of [...compacted].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
      const ms = Date.parse(c.at);
      if (!(ms >= firstRecord && ms <= nowMs)) continue;
      const touched = new Set([...c.wrote.works, ...c.wrote.decisions.map((d) => snap.decisions.get(d)?.work ?? "")].filter((w) => kept.has(w)));
      if (touched.size) compactions.push({ at: localIso(c.at), client: c.client, works: [...touched].sort(), trigger: c.trigger, tokens_before: c.tokens_before, tokens_after: c.tokens_after });
    }
    compactions.splice(0, Math.max(0, compactions.length - limits.compactions));

    return {
      version: GOAL_GRAPH_VERSION,
      minor: GOAL_GRAPH_MINOR,
      generated_at: generatedAt,
      root: basename(this.#store.root),
      works: works.map((w) => {
        const parent = parents.get(w.id);
        const parentOut = parent && kept.has(parent) ? parent : null;
        const replacedBy = replacements.get(w.id);
        const linkedAt = parent ? [...w.history].reverse().find((h) => h.field === "parent" && h.to === parent)?.at : undefined;
        const stale = this.#freshness.codes(w);
        return {
          id: w.id,
          purpose: Briefs.clip(w.purpose, WRITE_LIMITS.purpose),
          status: w.status,
          parent: parentOut,
          replaced_by: replacedBy && kept.has(replacedBy) ? replacedBy : null,
          next_action: Briefs.clip(w.next_action, WRITE_LIMITS.next_action),
          ...(w.waiting_on_user ? { waiting_on_user: Briefs.clip(w.waiting_on_user, WRITE_LIMITS.waiting_on_user) } : {}),
          created_at: localIso(w.created_at),
          updated_at: localIso(w.updated_at),
          top_level_confirmed: !parent && w.top_level,
          last_event_at: localIso(new Date(lastEvent.get(w.id)!)),
          // a parent with no history entry was written by hand: when it was attached is unknown, so not "at creation"
          parent_linked_late: parentOut !== null && (linkedAt === undefined || Date.parse(linkedAt) > Date.parse(w.created_at)),
          ...(stale.length ? { needs_update: stale } : {}),
        };
      }),
      decisions: graphDecisions,
      events: keptEvents.map(({ ms: _ms, ...e }) => e),
      coverage,
      ...(activity ? { activity } : {}),
      ...(compactions.length ? { compactions } : {}),
    };
  }
}
