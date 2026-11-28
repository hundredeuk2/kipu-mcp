// What a session's commits say the ledger should have caught up with: each commit made since the session started
// names its work in a `Ledger-Work: <id>` trailer, and a named work that does not exist, was not written during the
// session, or was closed with its old next action is something to fix. Each commit is reviewed once per session.

import { readWorkCommits, type WorkCommit } from "../activity.ts";
import type { FreshnessPolicy } from "../freshness.ts";
import type { SnapshotReader } from "../store/record-store.ts";

/** Commits since a time in a folder, with the work ids their trailers name. */
export interface WorkCommitSource {
  read(cwd: string, since: Date): Promise<WorkCommit[] | null>;
}

export class GitWorkCommits implements WorkCommitSource {
  readonly #gitBin: string | undefined;

  constructor(gitBin?: string) {
    this.#gitBin = gitBin;
  }

  read(cwd: string, since: Date): Promise<WorkCommit[] | null> {
    return readWorkCommits(cwd, { since, ...(this.#gitBin ? { gitBin: this.#gitBin } : {}) });
  }
}

export interface SessionReviewInput {
  /** the folder the session works in (its commits are read there) */
  cwd: string;
  /** when the session started */
  since: Date;
  /** commits already brought up in this session */
  reviewed: ReadonlySet<string>;
}

export interface SessionReviewResult {
  /** commits looked at for the first time now (to remember as reviewed) */
  reviewed: string[];
  /** one line per work to fix, empty when the ledger has caught up */
  findings: string[];
}

export class SessionReview {
  readonly #store: SnapshotReader;
  readonly #commits: WorkCommitSource;
  readonly #freshness: FreshnessPolicy;

  constructor(store: SnapshotReader, commits: WorkCommitSource, freshness: FreshnessPolicy) {
    this.#store = store;
    this.#commits = commits;
    this.#freshness = freshness;
  }

  async review(input: SessionReviewInput): Promise<SessionReviewResult> {
    const commits = (await this.#commits.read(input.cwd, input.since)) ?? [];
    const fresh = commits.filter((c) => !input.reviewed.has(c.sha));
    if (!fresh.length) return { reviewed: [], findings: [] };

    const snap = await this.#store.load();
    const since = input.since.getTime();
    const written = (id: string) =>
      Date.parse(snap.work.get(id)!.updated_at) >= since || [...snap.decisions.values()].some((d) => d.work === id && Date.parse(d.created_at) >= since);
    const byWork = new Map<string, number>();
    for (const c of fresh) for (const w of c.works) byWork.set(w, (byWork.get(w) ?? 0) + 1);
    const findings: string[] = [];
    for (const [id, n] of byWork) {
      const w = snap.work.get(id);
      const count = `${n} commit${n > 1 ? "s" : ""}`;
      if (!w) findings.push(`- ${id}: ${count}, no such work (create it or fix the trailer)`);
      else if (!written(id)) findings.push(`- ${id}: ${count}, record not updated this session`);
      else if (this.#freshness.has(w, "closed_with_old_next")) findings.push(`- ${id}: closed with its old next action (update or clear it)`);
    }
    return { reviewed: fresh.map((c) => c.sha), findings };
  }
}
