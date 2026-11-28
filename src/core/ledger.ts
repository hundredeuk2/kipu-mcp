// The work-context ledger as one object: the operations the MCP server, the CLI and the hooks call. It owns no
// behaviour of its own. It wires the store, the session logs, the clock and the rules into the services, and
// passes each call to the one service responsible. Any collaborator can be replaced through LedgerParts.

import { ProjectScopeSource, SystemClock, type Clock, type ScopeSource } from "./clock.ts";
import { FieldRules } from "./fields.ts";
import { FreshnessPolicy } from "./freshness.ts";
import type { GoalGraph } from "./graph.ts";
import type { LogEnv } from "./logs/session-log.ts";
import { SessionLogs } from "./logs/session-logs.ts";
import { EvidenceResolver, ProvenanceJudge, type WriteOptions } from "./provenance.ts";
import type { ProjectScope } from "./scope.ts";
import { DecisionService, type DecisionInput, type SupersedeInput } from "./services/decision-service.ts";
import { Doctor } from "./services/doctor.ts";
import { EvidenceFinder } from "./services/evidence-finder.ts";
import { GitCommits, GoalGraphBuilder, LogCompactions, type CommitSource, type CompactionSource, type GoalGraphOptions } from "./services/goal-graph-builder.ts";
import { ResumeService } from "./services/resume-service.ts";
import { RecordDetail, type RecordDetailResult, type RecordKind } from "./services/record-detail.ts";
import { SearchService, type SearchInput } from "./services/search-service.ts";
import { GitWorkCommits, SessionReview, type SessionReviewInput, type WorkCommitSource } from "./services/session-review.ts";
import { WorkService, type SetWorkInput } from "./services/work-service.ts";
import { MarkdownRecordStore } from "./store/markdown-store.ts";
import type { RecordStore, Snapshot } from "./store/record-store.ts";

export { LedgerError, type ErrorCode } from "./errors.ts";
export { READ_LIMITS } from "./briefs.ts";
export { GRAPH_LIMITS, type GoalGraphOptions } from "./services/goal-graph-builder.ts";
export type { DecisionInput, SupersedeInput } from "./services/decision-service.ts";
export type { SearchInput } from "./services/search-service.ts";
export type { SessionReviewInput, SessionReviewResult, WorkCommitSource } from "./services/session-review.ts";
export type { SetWorkInput } from "./services/work-service.ts";
export type { EvidenceInput, WriteOptions } from "./provenance.ts";
export type { Snapshot } from "./store/record-store.ts";

export interface LedgerOptions {
  logs?: LogEnv;
  now?: () => Date;
  /** what `~` in the scope settings expands to (default: the home folder) */
  home?: string;
}

/** Collaborators to use instead of the defaults (another store, more log clients, more freshness rules). */
export interface LedgerParts {
  store?: RecordStore;
  logs?: SessionLogs;
  clock?: Clock;
  scopes?: ScopeSource;
  freshness?: FreshnessPolicy;
  fields?: FieldRules;
  commits?: CommitSource;
  /** where sessions were compacted, for the map */
  compactions?: CompactionSource;
  /** commits with their work trailers (WORK_TRAILER), for reviewing a session */
  workCommits?: WorkCommitSource;
}

export class Ledger {
  readonly root: string;
  readonly #store: RecordStore;
  readonly #scopes: ScopeSource;
  readonly #clock: Clock;
  readonly #works: WorkService;
  readonly #decisions: DecisionService;
  readonly #search: SearchService;
  readonly #detail: RecordDetail;
  readonly #resume: ResumeService;
  readonly #doctor: Doctor;
  readonly #graph: GoalGraphBuilder;
  readonly #evidence: EvidenceFinder;
  readonly #sessions: SessionReview;

  constructor(root: string, opts: LedgerOptions = {}, parts: LedgerParts = {}) {
    this.root = root;
    const now = opts.now;
    const store = parts.store ?? new MarkdownRecordStore(root);
    const clock = parts.clock ?? (now ? { now } : new SystemClock());
    const scopes = parts.scopes ?? new ProjectScopeSource(root, opts.home);
    const logs = parts.logs ?? SessionLogs.fromEnv(opts.logs);
    const freshness = parts.freshness ?? new FreshnessPolicy();
    const fields = parts.fields ?? new FieldRules();
    const provenance = new ProvenanceJudge(logs, scopes);
    this.#store = store;
    this.#scopes = scopes;
    this.#clock = clock;
    this.#works = new WorkService(store, fields, freshness, clock);
    this.#decisions = new DecisionService(store, fields, new EvidenceResolver(logs, scopes, clock), clock);
    this.#search = new SearchService(store, provenance);
    this.#detail = new RecordDetail(store, provenance);
    this.#resume = new ResumeService(store, provenance, freshness, clock);
    this.#doctor = new Doctor(store, freshness, scopes);
    this.#graph = new GoalGraphBuilder(store, provenance, freshness, clock, parts.commits ?? new GitCommits(root), parts.compactions ?? new LogCompactions(logs, scopes));
    this.#evidence = new EvidenceFinder(logs, scopes);
    this.#sessions = new SessionReview(store, parts.workCommits ?? new GitWorkCommits(), freshness);
  }

  /** the store folder inside the repository */
  get dir(): string {
    return this.#store.dir;
  }

  /** Which sessions are this project's, and which are a person's. Re-read on every call, like the records. */
  scope(): ProjectScope {
    return this.#scopes.scope();
  }

  exists(): Promise<boolean> {
    return this.#store.exists();
  }

  /** Read every record. Malformed files are skipped and reported in `warnings`. */
  load(): Promise<Snapshot> {
    return this.#store.load();
  }

  setWorkContext(input: SetWorkInput, client: string) {
    return this.#works.set(input, client);
  }

  recordDecision(input: DecisionInput, client: string, opts: WriteOptions = {}) {
    return this.#decisions.record(input, client, opts);
  }

  supersedeDecision(input: SupersedeInput, client: string, opts: WriteOptions = {}) {
    return this.#decisions.supersede(input, client, opts);
  }

  search(input: SearchInput) {
    return this.#search.search(input);
  }

  /** One decision or work in full (reason, alternatives, evidence, replacement chain; or state and history), or null. */
  show(id: string, kind?: RecordKind): Promise<RecordDetailResult | null> {
    return this.#detail.show(id, kind);
  }
  /** Decisions counted by provenance, over all of them (for `stats`). */
  provenanceCounts(): Promise<Record<string, number>> {
    return this.#detail.provenanceCounts();
  }


  resume(input: { work_id?: string }) {
    return this.#resume.resume(input);
  }

  doctor(fix: boolean) {
    return this.#doctor.run(fix);
  }

  goalGraph(opts: GoalGraphOptions = {}): Promise<GoalGraph> {
    return this.#graph.build(opts);
  }

  /** What this session's commits say the ledger should have caught up with (the Stop hook asks this). */
  reviewSession(input: SessionReviewInput) {
    return this.#sessions.review(input);
  }

  findEvidence(input: { contains?: string; client?: string; limit?: number }) {
    return this.#evidence.find(input);
  }

  checkEvidence(client: string, session: string, message: string) {
    return this.#evidence.check(client, session, message);
  }

  /** What the local usage log holds (tool calls, no content), for `stats`. */
  usage() {
    return this.#store.readUsage();
  }

  async logUsage(tool: string, client: string, count: number, ok: boolean, purpose?: "dev") {
    await this.#store.appendUsage({ tool, at: this.#clock.now().toISOString(), client, count, ok, ...(purpose ? { purpose } : {}) });
  }
}
