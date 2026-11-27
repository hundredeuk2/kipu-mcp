// What the services need from storage, split by use: a read-only screen takes a SnapshotReader and cannot write.
// MarkdownRecordStore is the one implementation (files in the repository); a test or another backend can be another.

import type { Frontmatter } from "../frontmatter.ts";
import type { DecisionRecord, WorkRecord } from "../domain/records.ts";
import type { UsageEntry } from "../usage.ts";

/** A record as stored: its data, plus the raw frontmatter and body, so a rewrite keeps what a person added. */
export interface Stored<T> {
  record: T;
  fm: Frontmatter;
  body: string;
}

export interface Snapshot {
  work: Map<string, WorkRecord>;
  decisions: Map<string, DecisionRecord>;
  /** id → the decision that supersedes it, from either side of the link */
  successor: Map<string, string>;
  warnings: string[];
  /** record files parsed */
  filesRead: number;
  /** record files left out, with why (the same cases as `warnings`) */
  skipped: Array<{ path: string; reason: string }>;
}

/** Every record at once. Malformed files are skipped and reported. */
export interface SnapshotReader {
  exists(): Promise<boolean>;
  load(): Promise<Snapshot>;
}

export interface WorkReader {
  readWork(id: string): Promise<Stored<WorkRecord> | null>;
}

export interface WorkWriter {
  /** Fails with ExistsError when the id is taken. */
  createWork(work: WorkRecord): Promise<void>;
  /** Rewrites a work file, keeping extra keys and the body a person may have added. */
  replaceWork(previous: Stored<WorkRecord>, work: WorkRecord): Promise<void>;
}

export interface DecisionReader {
  readDecision(id: string): Promise<Stored<DecisionRecord> | null>;
}

export interface DecisionWriter {
  /** Fails with ExistsError when the id is taken. */
  createDecision(decision: DecisionRecord): Promise<void>;
  /** The second half of a supersede: mark the old decision. Caller holds its lock. */
  markSuperseded(oldId: string, newId: string): Promise<void>;
}

/** Serializing writers and keeping the store folder in shape. */
export interface StoreHousekeeping {
  init(): Promise<void>;
  lock<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** the local settings file exists but is not git-ignored */
  localConfigUnignored(): Promise<boolean>;
  /** lock files with their owner's state; with `clearDead`, dead ones are removed */
  locks(clearDead: boolean): Promise<Array<{ name: string; state: "alive" | "dead" | "unknown" | "cleared" }>>;
  appendUsage(entry: UsageEntry): Promise<void>;
  readUsage(): Promise<UsageEntry[]>;
}

export interface RecordStore extends SnapshotReader, WorkReader, WorkWriter, DecisionReader, DecisionWriter, StoreHousekeeping {
  /** the repository the records belong to */
  readonly root: string;
  /** the store folder inside it */
  readonly dir: string;
}
