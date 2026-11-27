// The work-context ledger: Markdown records under <repo>/<STORE_DIR>/ and the five operations on them.
//
// Supersede recovery rule: the new decision file (with `supersedes: <old>`) is the commit point.
// It is created first; the old file is marked second. If a crash lands in between, readers already
// treat the old decision as superseded (the link wins), and the next supersede/doctor on it repairs the file.

import { appendFile, readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { STORE_DIR } from "../name.ts";
import { FormatError, formatDocument, parseDocument, type Frontmatter } from "./frontmatter.ts";
import { clearDeadLock, createFile, ownerState, readLockOwner, ensureFile, ExistsError, LockTimeoutError, replaceFile, withLock } from "./fsutil.ts";
import { readCommits } from "./activity.ts";
import { needsUpdate, needsUpdateCodes, needsUpdateReason } from "./freshness.ts";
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
  type GraphCoverage,
  type GraphDecision,
  type GraphEvent,
} from "./graph.ts";
import { isSafeId, keyedId, keyHash, randomId } from "./ids.ts";
import { LOCAL_CONFIG_FILE, projectScope, type ProjectScope } from "./scope.ts";
import { findMessage, LOG_CLIENTS, listUserMessages, logEnvFrom, type LogClient, type LogEnv, type Lookup } from "./logs.ts";
import {
  CLOSED_STATUSES,
  decisionFromDoc,
  decisionToMarkdown,
  OPEN_STATUSES,
  sealOf,
  writtenProvenance,
  RecordError,
  WORK_STATUSES,
  workFromDoc,
  workToFrontmatter,
  type DecisionRecord,
  type EvidenceRecord,
  type HistoryEntry,
  type Provenance,
  type WorkRecord,
  type WorkStatus,
} from "./records.ts";
import { normalizeForMatch, oneLine, safeQuote, safeText, textHash, truncate } from "./text.ts";
import { appendUsage } from "./usage.ts";

export type ErrorCode =
  | "invalid_input"
  | "unknown_work"
  | "unknown_decision"
  | "reason_required"
  | "provenance_unverified"
  | "already_superseded"
  | "invalid_record"
  | "busy";

export class LedgerError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const LIMITS = { purpose: 300, next_action: 300, waiting_on_user: 300, status_reason: 300, choice: 200, reason: 2000, change_reason: 1000, item: 200, ref: 300, key: 200 };

export interface EvidenceInput {
  client: string;
  session?: string;
  message?: string;
  quote?: string;
}

export interface SetWorkInput {
  work_id?: string;
  purpose?: string;
  status?: string;
  next_action?: string;
  /** what the work waits for the person to decide or approve; "" clears it */
  waiting_on_user?: string;
  /** the goal this work serves; "" clears it */
  parent?: string;
  /** the work that took over (needs status dropped); "" clears it */
  replaced_by?: string;
  /** true: a person says this work has no goal above it (needs no parent); false undoes it. Setting a parent clears it. */
  top_level?: boolean;
  reason?: string;
  request_key?: string;
}

export interface DecisionInput {
  work_id: string;
  choice: string;
  reason: string;
  alternatives?: string[];
  refs?: string[];
  decided_by: string;
  evidence?: EvidenceInput[];
  request_key?: string;
}

export interface SupersedeInput extends Omit<DecisionInput, "work_id"> {
  old_id: string;
  change_reason: string;
  work_id?: string;
}

export interface SearchInput {
  query?: string;
  path?: string;
  work_id?: string;
  include_history?: boolean;
  kind?: "all" | "work" | "decision";
  limit?: number;
}

export interface WriteOptions {
  /** `manual` evidence counts as human-confirmed only through the CLI */
  manualAllowed?: boolean;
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

export interface LedgerOptions {
  logs?: LogEnv;
  now?: () => Date;
  /** what `~` in the scope settings expands to (default: the home folder) */
  home?: string;
}

/** Size limits of goalGraph (the newest are kept; coverage.truncated counts the rest) and the activity window. */
export const GRAPH_LIMITS = { works: 500, decisions: 2000, events: 5000, activityDays: 30 };

export interface GoalGraphOptions {
  limits?: Partial<typeof GRAPH_LIMITS>;
  /** false skips reading git (no `activity`, no coverage reason) */
  activity?: boolean;
  /** git executable; tests point it at a missing one */
  gitBin?: string;
}

/** One read call's view of the project (settings are re-read per call) and its log lookups. */
interface ReadCtx {
  scope: ProjectScope;
  cache: Map<string, Promise<Lookup>>;
}

const GITIGNORE = "# local-only: usage log for measurement, temp files, locks, personal settings\nusage.jsonl\ntmp/\nlocks/\nconfig.local.json\n";

function invalid(message: string): never {
  throw new LedgerError("invalid_input", message);
}

function line(value: string | undefined, field: keyof typeof LIMITS, required = false): string | undefined {
  if (value === undefined || value === null) {
    if (required) invalid(`${field} is required`);
    return undefined;
  }
  if (typeof value !== "string") invalid(`${field} must be a string`);
  const v = oneLine(value);
  if (required && v === "") invalid(`${field} is required`);
  if (Array.from(v).length > LIMITS[field]) invalid(`${field} is longer than ${LIMITS[field]} characters`);
  return safeText(v, LIMITS[field]);
}

function textField(value: string | undefined, field: "reason" | "change_reason", required: boolean): string {
  if (typeof value !== "string" || value.trim() === "") {
    if (required) invalid(`${field} is required`);
    return "";
  }
  if (Array.from(value.trim()).length > LIMITS[field]) invalid(`${field} is longer than ${LIMITS[field]} characters`);
  return safeText(value, LIMITS[field]);
}

/** An optional link to another work item: undefined = leave as is, "" = clear, otherwise a valid id. */
function workRef(value: string | undefined, field: "parent" | "replaced_by"): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") invalid(`${field} must be a string`);
  const v = value.trim();
  if (v !== "" && !isSafeId(v)) invalid(`${field} must be a work id`);
  return v;
}

function lines(values: string[] | undefined, field: "item" | "ref", name: string, max: number): string[] {
  if (values === undefined) return [];
  if (!Array.isArray(values)) invalid(`${name} must be a list`);
  if (values.length > max) invalid(`${name} has more than ${max} entries`);
  return values.map((v) => line(v, field, true)!).filter((v) => v !== "");
}

export class Ledger {
  readonly root: string;
  readonly dir: string;
  private readonly logs: LogEnv;
  private readonly now: () => Date;
  private readonly home: string | undefined;

  constructor(root: string, opts: LedgerOptions = {}) {
    this.root = root;
    this.dir = join(root, STORE_DIR);
    this.logs = opts.logs ?? logEnvFrom();
    this.now = opts.now ?? (() => new Date());
    this.home = opts.home;
  }

  /** Which sessions are this project's, and which are a person's. Re-read on every call, like the records. */
  scope(): ProjectScope {
    return projectScope(this.root, this.home !== undefined ? { home: this.home } : {});
  }

  private readCtx(): ReadCtx {
    return { scope: this.scope(), cache: new Map() };
  }

  get workDir() {
    return join(this.dir, "work");
  }
  get decisionsDir() {
    return join(this.dir, "decisions");
  }
  private get tmpDir() {
    return join(this.dir, "tmp");
  }
  private get lockDir() {
    return join(this.dir, "locks");
  }
  get usageFile() {
    return join(this.dir, "usage.jsonl");
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  async exists(): Promise<boolean> {
    try {
      return (await stat(this.dir)).isDirectory();
    } catch {
      return false;
    }
  }

  private async init(): Promise<void> {
    await ensureFile(join(this.dir, ".gitignore"), GITIGNORE);
    if (!(await this.ignoresLocalConfig())) await appendFile(join(this.dir, ".gitignore"), `${LOCAL_CONFIG_FILE}\n`); // stores made before 195
  }

  private async ignoresLocalConfig(): Promise<boolean> {
    const text = await readFile(join(this.dir, ".gitignore"), "utf8").catch(() => "");
    return text.split(/\r?\n/).some((l) => l.trim() === LOCAL_CONFIG_FILE || l.trim() === `/${LOCAL_CONFIG_FILE}`);
  }

  private async lock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await withLock(this.lockDir, name, fn);
    } catch (error) {
      if (error instanceof LockTimeoutError) throw new LedgerError("busy", error.message);
      throw error;
    }
  }

  private async readRaw(path: string): Promise<{ fm: Frontmatter; body: string } | null> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      return parseDocument(text);
    } catch (error) {
      if (error instanceof FormatError) throw new LedgerError("invalid_record", `${path}: ${error.message}`);
      throw error;
    }
  }

  private async readWork(id: string): Promise<{ work: WorkRecord; fm: Frontmatter; body: string } | null> {
    const raw = await this.readRaw(join(this.workDir, `${id}.md`));
    if (!raw) return null;
    try {
      return { work: workFromDoc(raw.fm, id), ...raw };
    } catch (error) {
      if (error instanceof RecordError) throw new LedgerError("invalid_record", `work/${id}.md: ${error.message}`);
      throw error;
    }
  }

  private async readDecision(id: string): Promise<{ decision: DecisionRecord; fm: Frontmatter; body: string } | null> {
    const raw = await this.readRaw(join(this.decisionsDir, `${id}.md`));
    if (!raw) return null;
    try {
      return { decision: decisionFromDoc(raw.fm, raw.body, id), ...raw };
    } catch (error) {
      if (error instanceof RecordError) throw new LedgerError("invalid_record", `decisions/${id}.md: ${error.message}`);
      throw error;
    }
  }

  /** Read every record. Malformed files are skipped and reported in `warnings`. */
  async load(): Promise<Snapshot> {
    const snap: Snapshot = { work: new Map(), decisions: new Map(), successor: new Map(), warnings: [], filesRead: 0, skipped: [] };
    const skip = (path: string, reason: string) => {
      snap.warnings.push(`${path}: ${reason}`);
      snap.skipped.push({ path, reason });
    };
    const read = async <T>(dir: string, label: string, parse: (fm: Frontmatter, body: string, id: string) => T, into: Map<string, T>) => {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        return;
      }
      for (const name of names.sort()) {
        if (!name.endsWith(".md")) continue;
        const id = name.slice(0, -3);
        if (!isSafeId(id)) {
          skip(`${label}/${name}`, "file name is not a valid id");
          continue;
        }
        try {
          const { fm, body } = parseDocument(await readFile(join(dir, name), "utf8"));
          into.set(id, parse(fm, body, id));
          snap.filesRead++;
        } catch (error) {
          if (error instanceof FormatError || error instanceof RecordError) skip(`${label}/${name}`, error.message);
          else throw error;
        }
      }
    };
    await read(this.workDir, "work", (fm, _body, id) => workFromDoc(fm, id), snap.work);
    await read(this.decisionsDir, "decisions", decisionFromDoc, snap.decisions);
    for (const d of snap.decisions.values()) {
      if (d.superseded_by) snap.successor.set(d.id, d.superseded_by);
    }
    for (const d of [...snap.decisions.values()].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
      if (d.supersedes) snap.successor.set(d.supersedes, d.id);
    }
    return snap;
  }

  // ── set_work_context ──

  async setWorkContext(input: SetWorkInput, client: string) {
    const purpose = line(input.purpose, "purpose");
    const nextAction = line(input.next_action, "next_action");
    const waiting = line(input.waiting_on_user, "waiting_on_user");
    const reason = line(input.reason, "status_reason") ?? "";
    const key = line(input.request_key, "key");
    let status: WorkStatus | undefined;
    if (input.status !== undefined) {
      if (!(WORK_STATUSES as readonly string[]).includes(input.status)) invalid(`status must be one of ${WORK_STATUSES.join(", ")}`);
      status = input.status as WorkStatus;
    }
    if (input.work_id !== undefined && !isSafeId(input.work_id)) invalid("work_id must be lowercase letters, digits, '.', '_' or '-' (max 64)");
    const parent = workRef(input.parent, "parent");
    const replacedBy = workRef(input.replaced_by, "replaced_by");
    if (input.top_level !== undefined && typeof input.top_level !== "boolean") invalid("top_level must be true or false");
    if (input.top_level === true && parent) invalid("a work item with a parent is not top-level; give one or the other");
    // linking a work up says it is not top-level
    const topLevel = parent ? false : input.top_level;
    await this.init();

    for (let attempt = 0; attempt < 5; attempt++) {
      const id = input.work_id ?? (key ? keyedId("w", key) : randomId("w"));
      const outcome = await this.lock(`work-${id}`, async () => {
        const current = await this.readWork(id);
        const at = this.stamp();
        if (!current) {
          if (!purpose) invalid("purpose is required to create a work item");
          const st = status ?? "active";
          await this.checkLinks(id, st, parent ?? "", replacedBy ?? "");
          const work: WorkRecord = {
            id,
            purpose,
            status: st,
            next_action: nextAction ?? "",
            waiting_on_user: waiting ?? "",
            parent: parent ?? "",
            replaced_by: replacedBy ?? "",
            top_level: topLevel === true,
            created_at: at,
            updated_at: at,
            client,
            history: [
              { at, client, field: "created", from: "", to: st, reason },
              ...(waiting ? [{ at, client, field: "waiting_on_user", from: "", to: waiting, reason }] : []),
              ...(parent ? [{ at, client, field: "parent", from: "", to: parent, reason }] : []),
              ...(replacedBy ? [{ at, client, field: "replaced_by", from: "", to: replacedBy, reason }] : []),
              ...(topLevel ? [{ at, client, field: "top_level", from: "false", to: "true", reason }] : []),
            ],
          };
          await createFile(join(this.workDir, `${id}.md`), formatDocument(workToFrontmatter(work), ""), this.tmpDir);
          return { status: "created" as const, work };
        }
        if (input.work_id === undefined) {
          // generated id: either a retried create (same key) or a random collision
          return key ? { status: "exists" as const, work: current.work } : null;
        }
        const w = current.work;
        const changes: HistoryEntry[] = [];
        if (purpose !== undefined && purpose !== w.purpose) changes.push({ at, client, field: "purpose", from: w.purpose, to: purpose, reason });
        if (status !== undefined && status !== w.status) {
          if (!reason) throw new LedgerError("reason_required", `changing status ${w.status} → ${status} needs a reason`);
          changes.push({ at, client, field: "status", from: w.status, to: status, reason });
        }
        if (nextAction !== undefined && nextAction !== w.next_action) changes.push({ at, client, field: "next_action", from: w.next_action, to: nextAction, reason });
        if (waiting !== undefined && waiting !== w.waiting_on_user) changes.push({ at, client, field: "waiting_on_user", from: w.waiting_on_user, to: waiting, reason });
        if (parent !== undefined && parent !== w.parent) changes.push({ at, client, field: "parent", from: w.parent, to: parent, reason });
        if (replacedBy !== undefined && replacedBy !== w.replaced_by) changes.push({ at, client, field: "replaced_by", from: w.replaced_by, to: replacedBy, reason });
        if (topLevel !== undefined && topLevel !== w.top_level) {
          if (topLevel && (parent ?? w.parent)) invalid(`work item ${id} has parent "${w.parent}"; clear it (parent "") to mark it top-level`);
          changes.push({ at, client, field: "top_level", from: String(w.top_level), to: String(topLevel), reason });
        }
        if (changes.length === 0) return { status: "unchanged" as const, work: w };
        await this.checkLinks(id, status ?? w.status, parent ?? w.parent, replacedBy ?? w.replaced_by, { parent: parent !== undefined && parent !== w.parent, replaced_by: replacedBy !== undefined && replacedBy !== w.replaced_by });
        const updated: WorkRecord = {
          ...w,
          purpose: purpose ?? w.purpose,
          status: status ?? w.status,
          next_action: nextAction ?? w.next_action,
          waiting_on_user: waiting ?? w.waiting_on_user,
          parent: parent ?? w.parent,
          replaced_by: replacedBy ?? w.replaced_by,
          top_level: topLevel ?? w.top_level,
          updated_at: at,
          history: [...w.history, ...changes],
        };
        // keep any extra keys and the free-form body a person may have added (a cleared waiting_on_user goes)
        const { waiting_on_user: _old, ...kept } = current.fm;
        const fm = { ...kept, ...workToFrontmatter(updated) };
        await replaceFile(join(this.workDir, `${id}.md`), formatDocument(fm, current.body), this.tmpDir);
        // said right away, to the agent that just closed it
        const why = needsUpdateReason(updated);
        const stale = why ? { needs_update: why } : {};
        return { status: "updated" as const, work: updated, changed: changes.map((c) => c.field), ...stale };
      });
      if (outcome) return { ...outcome, work: workBrief(outcome.work) };
    }
    throw new LedgerError("busy", "could not allocate a work id");
  }

  /**
   * Links between work items: the target exists, is not the item itself, and following the links from it
   * never comes back (no cycles). replaced_by is only for a dropped work. Only links being set now are
   * checked against the other records, so an old hand edit elsewhere does not block unrelated updates.
   */
  private async checkLinks(id: string, status: WorkStatus, parent: string, replacedBy: string, changed = { parent: true, replaced_by: true }) {
    if (replacedBy && status !== "dropped") {
      invalid(`replaced_by is for a dropped work item (status is ${status}); set status "dropped" with a reason, or clear replaced_by with ""`);
    }
    const links = [
      ["parent", parent, changed.parent],
      ["replaced_by", replacedBy, changed.replaced_by],
    ] as const;
    if (!links.some(([, target, isNew]) => target && isNew)) return;
    const { work } = await this.load();
    for (const [field, target, isNew] of links) {
      if (!target || !isNew) continue;
      if (target === id) invalid(`a work item cannot be its own ${field}`);
      if (!work.has(target)) throw new LedgerError("unknown_work", `${field}: no work item "${target}"`);
      const path = [id, target];
      const seen = new Set(path);
      for (let next = work.get(target)![field]; next; next = work.get(next)?.[field] ?? "") {
        path.push(next);
        if (next === id) invalid(`${field} "${target}" would make a cycle: ${path.join(" → ")}`);
        if (seen.has(next)) break; // an existing cycle among other records (doctor reports it)
        seen.add(next);
      }
    }
  }

  // ── evidence ──

  private async resolveEvidence(inputs: EvidenceInput[] | undefined, opts: WriteOptions) {
    if (inputs === undefined) return [];
    if (!Array.isArray(inputs) || inputs.length > 5) invalid("evidence must be a list of at most 5 items");
    const out: Array<EvidenceRecord & { check: string }> = [];
    const scope = this.scope();
    for (const ev of inputs) {
      const at = this.stamp();
      const quoteIn = ev.quote !== undefined ? safeQuote(String(ev.quote)) : "";
      if (ev.client === "manual") {
        if (!quoteIn) invalid("manual evidence needs a quote");
        const ok = opts.manualAllowed === true;
        out.push({ client: "manual", session: "", message: "", role: "", quote: quoteIn, verified: ok, checked_at: at, via: ok ? "cli" : "", text_hash: "", check: ok ? "manual" : "manual_needs_cli" });
        continue;
      }
      if (!(LOG_CLIENTS as readonly string[]).includes(ev.client)) invalid(`evidence client must be one of ${[...LOG_CLIENTS, "manual"].join(", ")}`);
      const client = ev.client as LogClient;
      if (scope.problem) {
        if (!ev.quote && !(ev.session && ev.message)) invalid("evidence needs session and message ids, or a quote of the user's message");
        out.push({ client, session: ev.session ?? "", message: ev.message ?? "", role: "", quote: quoteIn, verified: false, checked_at: at, via: "log", text_hash: "", check: `unavailable: ${scope.problem}` });
        continue;
      }
      if (ev.session && ev.message) {
        const found = await findMessage(this.logs, client, scope, ev.session, ev.message);
        const base = { client, session: ev.session, message: ev.message, checked_at: at, via: "log", text_hash: "" };
        if (found.status !== "found") {
          const check = found.status === "unavailable" ? `unavailable: ${found.reason}` : found.status === "other_project" ? "other_project" : "not_found";
          out.push({ ...base, role: "", quote: quoteIn, verified: false, check });
          continue;
        }
        const { msg } = found;
        const matches = !ev.quote || normalizeForMatch(msg.text).includes(normalizeForMatch(String(ev.quote)));
        const human = scope.isHuman(msg.cwd);
        const verified = msg.role === "user" && matches && human;
        out.push({
          ...base,
          role: msg.role,
          quote: quoteIn || safeQuote(msg.text),
          verified,
          text_hash: verified ? textHash(msg.text) : "",
          check: verified ? "verified" : msg.role !== "user" ? `not_user (${msg.role})` : !matches ? "quote_mismatch" : "not_human_session",
        });
        continue;
      }
      if (!ev.quote) invalid("evidence needs session and message ids, or a quote of the user's message");
      const byQuote = (humanOnly: boolean) => listUserMessages(this.logs, client, scope, { contains: String(ev.quote), limit: 1, maxSessions: 20, humanOnly });
      const listing = await byQuote(scope.human !== null);
      if (listing.status === "unavailable" || listing.messages.length === 0) {
        // say why when the quote is there but only in a session that does not count as the person's
        const elsewhere = scope.human !== null && listing.status === "ok" ? await byQuote(false) : null;
        const notHuman = elsewhere?.status === "ok" && elsewhere.messages.length > 0;
        out.push({ client, session: "", message: "", role: "", quote: quoteIn, verified: false, checked_at: at, via: "log", text_hash: "", check: listing.status === "unavailable" ? `unavailable: ${listing.reason}` : notHuman ? "not_human_session" : "not_found" });
        continue;
      }
      const msg = listing.messages[0]!;
      out.push({ client, session: msg.session, message: msg.message, role: "user", quote: quoteIn, verified: true, checked_at: at, via: "log", text_hash: textHash(msg.text), check: "verified" });
    }
    return out;
  }

  private checkProvenance(decidedBy: string, evidence: Array<EvidenceRecord & { check: string }>) {
    if (decidedBy !== "user" && decidedBy !== "agent") invalid("decided_by must be 'user' or 'agent'");
    if (decidedBy === "user" && !evidence.some((e) => e.verified)) {
      throw new LedgerError(
        "provenance_unverified",
        "decided_by 'user' needs evidence that resolves to the user's own message in a session log (see find_evidence), or manual evidence entered through the CLI. Otherwise record it with decided_by 'agent'.",
        { evidence: evidence.map((e) => ({ client: e.client, session: e.session, message: e.message, check: e.check })) },
      );
    }
  }

  private buildDecision(id: string, input: DecisionInput, evidence: EvidenceRecord[], client: string, extra: { supersedes?: string; change_reason?: string }): DecisionRecord {
    const d: DecisionRecord = {
      id,
      work: input.work_id,
      status: "current",
      choice: line(input.choice, "choice", true)!,
      decided_by: input.decided_by as "user" | "agent",
      alternatives: lines(input.alternatives, "item", "alternatives", 10),
      refs: lines(input.refs, "ref", "refs", 20),
      supersedes: extra.supersedes ?? "",
      superseded_by: "",
      evidence,
      created_at: this.stamp(),
      client,
      request_key: input.request_key ? keyHash(input.request_key) : "",
      seal: "",
      reason: textField(input.reason, "reason", true),
      change_reason: extra.change_reason ?? "",
    };
    d.seal = sealOf(d);
    return d;
  }

  private validateDecisionInput(input: Omit<DecisionInput, "work_id">) {
    line(input.choice, "choice", true);
    textField(input.reason, "reason", true);
    lines(input.alternatives, "item", "alternatives", 10);
    lines(input.refs, "ref", "refs", 20);
    line(input.request_key, "key");
    if (input.decided_by !== "user" && input.decided_by !== "agent") invalid("decided_by must be 'user' or 'agent'");
  }

  private async requireWork(id: string) {
    if (!isSafeId(id)) invalid("work_id is not a valid id");
    if (!(await this.readWork(id))) throw new LedgerError("unknown_work", `no work item "${id}" — create it with set_work_context first`);
  }

  // ── record_decision ──

  async recordDecision(input: DecisionInput, client: string, opts: WriteOptions = {}) {
    this.validateDecisionInput(input);
    if (typeof input.work_id !== "string") invalid("work_id is required");
    await this.requireWork(input.work_id);
    await this.init();
    const key = input.request_key;
    if (key) {
      const existing = await this.readDecision(keyedId("d", key));
      if (existing) return { status: "exists" as const, decision: decisionBrief(existing.decision, existing.decision.status, writtenProvenance(existing.decision)) };
    }
    const evidence = await this.resolveEvidence(input.evidence, opts);
    this.checkProvenance(input.decided_by, evidence);
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = key ? keyedId("d", key) : randomId("d");
      const d = this.buildDecision(id, input, evidence.map(stripCheck), client, {});
      try {
        await createFile(join(this.decisionsDir, `${id}.md`), decisionToMarkdown(d), this.tmpDir);
        return { status: "recorded" as const, decision: decisionBrief(d, "current", writtenProvenance(d)), evidence: evidence.map(checkBrief) };
      } catch (error) {
        if (!(error instanceof ExistsError)) throw error;
        if (key) {
          const existing = await this.readDecision(id);
          if (existing) return { status: "exists" as const, decision: decisionBrief(existing.decision, existing.decision.status, writtenProvenance(existing.decision)) };
        }
      }
    }
    throw new LedgerError("busy", "could not allocate a decision id");
  }

  // ── supersede_decision ──

  async supersedeDecision(input: SupersedeInput, client: string, opts: WriteOptions = {}) {
    if (typeof input.old_id !== "string" || !isSafeId(input.old_id)) invalid("old_id is not a valid id");
    this.validateDecisionInput(input);
    const changeReason = textField(input.change_reason, "change_reason", true);
    await this.init();
    const oldId = input.old_id;
    return this.lock(`decision-${oldId}`, async () => {
      const old = await this.readDecision(oldId);
      if (!old) throw new LedgerError("unknown_decision", `no decision "${oldId}"`);
      const workId = input.work_id ?? old.decision.work;
      await this.requireWork(workId);
      const key = input.request_key;
      if (key) {
        const existing = await this.readDecision(keyedId("d", key));
        if (existing) {
          // retried call: finish the second half if the first attempt stopped after the commit point
          if (existing.decision.supersedes === oldId) await this.markSuperseded(oldId, existing.decision.id);
          return { status: "exists" as const, decision: decisionBrief(existing.decision, existing.decision.status, writtenProvenance(existing.decision)) };
        }
      }
      const snap = await this.load();
      const successor = snap.successor.get(oldId);
      if (old.decision.status === "superseded" || successor) {
        if (successor && snap.decisions.get(successor)?.supersedes === oldId) await this.markSuperseded(oldId, successor);
        throw new LedgerError("already_superseded", `decision ${oldId} is already superseded${successor ? ` by ${successor}` : ""}; supersede the current one instead`, { superseded_by: successor ?? "" });
      }
      const evidence = await this.resolveEvidence(input.evidence, opts);
      this.checkProvenance(input.decided_by, evidence);
      const full: DecisionInput = { ...input, work_id: workId };
      for (let attempt = 0; attempt < 5; attempt++) {
        const id = key ? keyedId("d", key) : randomId("d");
        const d = this.buildDecision(id, full, evidence.map(stripCheck), client, { supersedes: oldId, change_reason: changeReason });
        try {
          await createFile(join(this.decisionsDir, `${id}.md`), decisionToMarkdown(d), this.tmpDir); // commit point
        } catch (error) {
          if (error instanceof ExistsError && !key) continue;
          throw error;
        }
        await this.markSuperseded(oldId, id);
        return { status: "superseded" as const, old_id: oldId, decision: decisionBrief(d, "current", writtenProvenance(d)), evidence: evidence.map(checkBrief) };
      }
      throw new LedgerError("busy", "could not allocate a decision id");
    });
  }

  /** Second half of a supersede. Caller holds the old decision's lock. */
  private async markSuperseded(oldId: string, newId: string) {
    const old = await this.readDecision(oldId);
    if (!old || (old.decision.status === "superseded" && old.decision.superseded_by === newId)) return;
    const fm = { ...old.fm, status: "superseded", superseded_by: newId };
    await replaceFile(join(this.decisionsDir, `${oldId}.md`), formatDocument(fm, old.body), this.tmpDir);
  }

  /** Report malformed files, half-finished supersedes, broken seals and dead locks; with `fix`, repair what is safe. */
  async doctor(fix: boolean) {
    const snap = await this.load();
    const issues: string[] = [...snap.warnings];
    let fixed = 0;
    for (const field of ["parent", "replaced_by"] as const) issues.push(...safeLinks(snap.work, field).issues);
    for (const n of needsUpdate(snap.work.values())) issues.push(`work/${n.work}.md: ${n.reason}`);
    const { problem } = this.scope();
    if (problem) issues.push(`${problem} — no log message counts as the user's until it is fixed`);
    if ((await stat(join(this.dir, LOCAL_CONFIG_FILE)).catch(() => null)) && !(await this.ignoresLocalConfig())) {
      if (fix) {
        await this.init();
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
            await this.init();
            await this.lock(`decision-${old.id}`, () => this.markSuperseded(old.id, d.id));
            fixed++;
          }
        }
      }
      if (d.superseded_by && !snap.decisions.has(d.superseded_by)) issues.push(`decisions/${d.id}.md: superseded_by missing decision ${d.superseded_by}`);
      if (!snap.work.has(d.work)) issues.push(`decisions/${d.id}.md: work item ${d.work} not found`);
      if (d.decided_by === "user" && d.seal !== sealOf(d)) issues.push(`decisions/${d.id}.md: provenance seal does not match (edited by hand?) — shown as user·unverified`);
    }
    for (const name of await readdir(this.lockDir).catch(() => [] as string[])) {
      if (!name.endsWith(".lock")) continue;
      const path = join(this.lockDir, name);
      if (fix) {
        const state = await clearDeadLock(path);
        if (state === "dead") fixed++;
        else if (state !== "missing") issues.push(`locks/${name}: held by a ${state} owner`);
        continue;
      }
      const owner = await readLockOwner(path);
      if (owner === "missing") continue;
      const state = ownerState(owner);
      issues.push(`locks/${name}: held by a ${state} owner${state === "dead" ? " (doctor --fix removes it)" : ""}`);
    }
    return { issues: issues.map((i) => truncate(i, 300)), fixed };
  }

  // ── provenance on read ──

  /**
   * What a "who decided" claim is worth now, not what the file says:
   * - user·log: seal intact and a cited log message still checks out (this project, role user, same text)
   * - user·manual: seal intact and the evidence is a quote a person entered through the CLI
   * - user·unconfirmed: seal intact, but the cited logs cannot be read any more (pruned, moved, new format)
   * - user·unverified: no seal, broken seal, or the log contradicts the evidence
   */
  private async provenanceOf(d: DecisionRecord, ctx: ReadCtx): Promise<Provenance> {
    if (d.decided_by === "agent") return "agent";
    if (!d.seal || d.seal !== sealOf(d)) return "user·unverified";
    const { scope, cache } = ctx;
    let unconfirmed = false;
    for (const e of d.evidence) {
      if (!e.verified || (e.client !== "claude-code" && e.client !== "codex") || !e.session || !e.message || !e.text_hash) continue;
      if (scope.problem) {
        unconfirmed = true; // the settings that decide which sessions count cannot be read
        continue;
      }
      const key = `${e.client}\0${e.session}\0${e.message}`;
      let pending = cache.get(key);
      if (!pending) {
        pending = findMessage(this.logs, e.client, scope, e.session, e.message);
        cache.set(key, pending);
      }
      const found = await pending;
      // a message from a session outside human_session_paths contradicts "the user decided", like another project
      if (found.status === "found" && found.msg.role === "user" && textHash(found.msg.text) === e.text_hash && scope.isHuman(found.msg.cwd)) return "user·log";
      if (found.status === "unavailable" || found.status === "no_session") unconfirmed = true;
    }
    if (d.evidence.some((e) => e.verified && e.client === "manual" && e.via === "cli")) return "user·manual";
    return unconfirmed ? "user·unconfirmed" : "user·unverified";
  }

  // ── search_records ──

  async search(input: SearchInput) {
    const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 10)), 50);
    const kind = input.kind ?? "all";
    if (input.work_id !== undefined && !isSafeId(input.work_id)) invalid("work_id is not a valid id");
    const terms = normalizeForMatch(input.query ?? "").split(" ").filter(Boolean);
    const matches = (text: string) => {
      const hay = normalizeForMatch(text);
      return terms.every((t) => hay.includes(t));
    };
    const path = input.path ? input.path.replace(/^\.\//, "") : "";
    const snap = await this.load();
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
    const ctx = this.readCtx();
    const items: Array<ReturnType<typeof decisionBrief> | ReturnType<typeof workBrief>> = [];
    for (const h of hits.slice(0, limit)) {
      if (h.d) items.push(decisionBrief(h.d, h.eff!, await this.provenanceOf(h.d, ctx), snap.successor.get(h.d.id)));
      else items.push(workBrief(h.w!));
    }
    const kept = fitList(items, READ_LIMITS.searchTotal, (list) => ({ items: list }));
    return {
      items: kept,
      total: hits.length,
      ...(kept.length < items.length ? { omitted_for_size: items.length - kept.length } : {}),
      ...(snap.warnings.length ? { warnings: snap.warnings.slice(0, 3).map((w) => truncate(w, 200)), skipped_files: snap.warnings.length } : {}),
    };
  }

  // ── resume_context ──

  async resume(input: { work_id?: string }) {
    if (input.work_id !== undefined && !isSafeId(input.work_id)) invalid("work_id is not a valid id");
    const snap = await this.load();
    const open = [...snap.work.values()].filter((w) => OPEN_STATUSES.has(w.status)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const work = input.work_id ? snap.work.get(input.work_id) : open[0];
    if (!work) {
      return { found: false as const, message: input.work_id ? `No work item "${input.work_id}" is recorded.` : "No active work item is recorded." };
    }
    const forWork = [...snap.decisions.values()].filter((d) => d.work === work.id).sort((a, b) => b.created_at.localeCompare(a.created_at));
    const current = forWork.filter((d) => d.status === "current" && !snap.successor.has(d.id));
    const lastStatus = [...work.history].reverse().find((h) => h.field === "status");
    // the goals above this work, nearest first (cycle-safe, at most 5)
    const parents = safeLinks(snap.work, "parent").links;
    const goalPath: Array<{ id: string; purpose: string; status: string }> = [];
    for (let p = parents.get(work.id); p && goalPath.length < 5; p = parents.get(p)) {
      const g = snap.work.get(p)!;
      goalPath.push({ id: g.id, purpose: clip(g.purpose, READ_LIMITS.brief), status: g.status });
    }
    const ctx = this.readCtx();
    const decisions = [];
    for (const d of current.slice(0, 8)) {
      decisions.push({
        id: d.id,
        choice: clip(d.choice, READ_LIMITS.choice),
        reason: clip(d.reason, READ_LIMITS.reason),
        decided_by: d.decided_by,
        provenance: await this.provenanceOf(d, ctx),
      });
    }
    const stale = needsUpdate(snap.work.values()).slice(0, 3);
    // every work's, not only the one summarized: what the person is asked must not hide behind another work
    const waiting = [...snap.work.values()]
      .filter((w) => w.waiting_on_user && !CLOSED_STATUSES.has(w.status))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 5)
      .map((w) => ({ work: w.id, purpose: clip(w.purpose, 60), ask: clip(w.waiting_on_user, READ_LIMITS.next_action) }));
    const base = {
      found: true as const,
      /** when this answer was made: a summary kept in a long session can be days old */
      as_of: localIso(this.now()),
      ...(waiting.length ? { waiting_on_user: waiting } : {}),
      ...(stale.length ? { needs_update: stale } : {}),
      work: {
        id: work.id,
        purpose: clip(work.purpose, READ_LIMITS.purpose),
        status: work.status,
        next_action: clip(work.next_action, READ_LIMITS.next_action),
        updated_at: clip(work.updated_at, READ_LIMITS.stamp),
        ...(goalPath.length ? { goal_path: goalPath } : {}),
        ...(work.replaced_by ? { replaced_by: work.replaced_by } : {}),
        ...(lastStatus
          ? {
              last_status_change: {
                from: clip(lastStatus.from, READ_LIMITS.status),
                to: clip(lastStatus.to, READ_LIMITS.status),
                reason: clip(lastStatus.reason, READ_LIMITS.reason),
                at: clip(lastStatus.at, READ_LIMITS.stamp),
              },
            }
          : {}),
      },
      decisions,
      more_decisions: Math.max(0, current.length - 8),
      recent_supersessions: forWork
        .filter((d) => d.supersedes)
        .slice(0, 3)
        .map((d) => ({
          old_id: d.supersedes,
          old_choice: clip(snap.decisions.get(d.supersedes)?.choice ?? "", READ_LIMITS.brief),
          new_id: d.id,
          new_choice: clip(d.choice, READ_LIMITS.brief),
          change_reason: clip(d.change_reason, READ_LIMITS.reason),
          at: clip(d.created_at, READ_LIMITS.stamp),
        })),
      other_open: open
        .filter((w) => w.id !== work.id)
        .slice(0, 5)
        .map((w) => ({ id: w.id, purpose: clip(w.purpose, 60) })),
    };
    // whole-response cap: drop the least important lists first
    const kept = fitList(base.decisions, READ_LIMITS.resumeTotal, (list) => ({ ...base, decisions: list }));
    const omitted = base.decisions.length - kept.length;
    return { ...base, decisions: kept, more_decisions: base.more_decisions + omitted };
  }

  // ── goal map (contract v1.1, graph.ts) ──

  /**
   * Everything a goal-map screen draws: works with their goal links, decisions with provenance, events oldest
   * first, what the picture covers, and commits per day as a stand-in for unrecorded work. Never fails because
   * git is missing or unreadable: `activity` is left out and `coverage` says why.
   */
  async goalGraph(opts: GoalGraphOptions = {}): Promise<GoalGraph> {
    const limits = { ...GRAPH_LIMITS, ...opts.limits };
    const snap = await this.load();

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
        from: d.supersedes ? clip(old?.choice ?? d.supersedes, LIMITS.choice) : null,
        to: clip(d.choice, LIMITS.choice),
        reason: clip(d.supersedes ? d.change_reason || d.reason : d.reason, LIMITS.reason),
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

    const ctx = this.readCtx();
    const graphDecisions: GraphDecision[] = [];
    for (const d of decisions) {
      const superseded = d.status === "superseded" || snap.successor.has(d.id);
      graphDecisions.push({
        id: d.id,
        work: d.work,
        choice: clip(d.choice, LIMITS.choice),
        reason: truncate(d.reason.trim(), LIMITS.reason),
        decided_by: d.decided_by,
        provenance: await this.provenanceOf(d, ctx),
        status: superseded ? "superseded" : "current",
        supersedes: d.supersedes || null,
        superseded_by: d.superseded_by || snap.successor.get(d.id) || null,
        created_at: localIso(d.created_at),
        evidence: d.evidence.map((e) => ({ client: e.client, session: e.session || null, message: e.message || null, quote: safeQuote(e.quote) })),
        alternatives: d.alternatives.slice(0, 10).map((a) => clip(a, LIMITS.item)),
      });
    }

    const generatedAt = localIso(this.now());
    const coverage: GraphCoverage = {
      generated_at: generatedAt,
      last_record_at: Number.isFinite(lastRecord) ? localIso(new Date(lastRecord)) : null,
      ledger_started_at: Number.isFinite(firstRecord) ? localIso(new Date(firstRecord)) : null,
      files_read: allWorks.length + allDecisions.length,
      files_skipped: skipped.map((f) => ({ path: truncate(f.path, 120), reason: truncate(f.reason, 200) })),
      entries_skipped: entriesSkipped,
      truncated: { works: allWorks.length - works.length, decisions: allDecisions.length - decisions.length, events: events.length - keptEvents.length },
    };
    let activity: ActivityDay[] | undefined;
    if (opts.activity !== false) {
      const since = new Date(this.now().getTime() - limits.activityDays * 86_400_000);
      const read = await readCommits(this.root, { since, ...(opts.gitBin ? { gitBin: opts.gitBin } : {}) }).catch(() => ({ status: "unavailable" as const, reason: "git_failed" as const }));
      if (read.status === "ok") activity = activityByDay(read.commits, events, since);
      else coverage.activity_unavailable = read.reason;
    }

    return {
      version: GOAL_GRAPH_VERSION,
      minor: GOAL_GRAPH_MINOR,
      generated_at: generatedAt,
      root: basename(this.root),
      works: works.map((w) => {
        const parent = parents.get(w.id);
        const parentOut = parent && kept.has(parent) ? parent : null;
        const replacedBy = replacements.get(w.id);
        const linkedAt = parent ? [...w.history].reverse().find((h) => h.field === "parent" && h.to === parent)?.at : undefined;
        const stale = needsUpdateCodes(w);
        return {
          id: w.id,
          purpose: clip(w.purpose, LIMITS.purpose),
          status: w.status,
          parent: parentOut,
          replaced_by: replacedBy && kept.has(replacedBy) ? replacedBy : null,
          next_action: clip(w.next_action, LIMITS.next_action),
          ...(w.waiting_on_user ? { waiting_on_user: clip(w.waiting_on_user, LIMITS.waiting_on_user) } : {}),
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
    };
  }

  // ── evidence picking (CLI + MCP find_evidence) ──

  async findEvidence(input: { contains?: string; client?: string; limit?: number }) {
    const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 8)), 20);
    if (input.client !== undefined && !(LOG_CLIENTS as readonly string[]).includes(input.client)) invalid(`client must be one of ${LOG_CLIENTS.join(", ")}`);
    const clients = input.client ? [input.client as LogClient] : [...LOG_CLIENTS];
    const all: Array<{ client: string; session: string; message: string; at: string; excerpt: string }> = [];
    const unavailable: Record<string, string> = {};
    const scope = this.scope();
    if (scope.problem) return { messages: all, unavailable: Object.fromEntries(clients.map((c) => [c, scope.problem!])) };
    const humanOnly = scope.human !== null;
    for (const client of clients) {
      const listing = await listUserMessages(this.logs, client, scope, { ...(input.contains ? { contains: input.contains } : {}), limit, humanOnly });
      if (listing.status === "unavailable") {
        unavailable[client] = listing.reason;
        continue;
      }
      if (listing.skipped) unavailable[client] = listing.skipped;
      for (const m of listing.messages) all.push({ client, session: m.session, message: m.message, at: clip(m.at, READ_LIMITS.stamp), excerpt: safeQuote(m.text, 120) });
    }
    all.sort((a, b) => b.at.localeCompare(a.at));
    return { messages: all.slice(0, limit), ...(humanOnly ? { human_sessions_only: true } : {}), ...(Object.keys(unavailable).length ? { unavailable } : {}) };
  }

  async checkEvidence(client: string, session: string, message: string) {
    if (!(LOG_CLIENTS as readonly string[]).includes(client)) invalid(`client must be one of ${LOG_CLIENTS.join(", ")}`);
    const scope = this.scope();
    if (scope.problem) return { status: "unavailable" as const, reason: scope.problem };
    const found = await findMessage(this.logs, client as LogClient, scope, session, message);
    if (found.status === "found") {
      const human = scope.human === null ? {} : { human_session: scope.isHuman(found.msg.cwd) };
      return { status: "found" as const, role: found.msg.role, at: found.msg.at, excerpt: safeQuote(found.msg.text), ...human };
    }
    return found;
  }

  async logUsage(tool: string, client: string, count: number, ok: boolean, purpose?: "dev") {
    if (!(await this.exists())) return;
    await appendUsage(this.usageFile, { tool, at: this.stamp(), client, count, ok, ...(purpose ? { purpose } : {}) }).catch(() => undefined);
  }
}

/** Read responses are capped too: files can be edited by hand to any length. */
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

/** one line, at most `max` characters, "…" when cut */
function clip(text: string, max: number): string {
  return truncate(oneLine(text), max);
}

/** Longest prefix of `items` whose wrapped JSON stays within `maxChars` (always at least one item). */
function fitList<T, W>(items: T[], maxChars: number, wrap: (list: T[]) => W): T[] {
  let n = items.length;
  while (n > 1 && JSON.stringify(wrap(items.slice(0, n))).length > maxChars) n--;
  return items.slice(0, n);
}

function stripCheck(e: EvidenceRecord & { check: string }): EvidenceRecord {
  const { check: _check, ...rest } = e;
  return rest;
}

function checkBrief(e: EvidenceRecord & { check: string }) {
  return { client: e.client, check: e.check };
}

export function workBrief(w: WorkRecord) {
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

export function decisionBrief(d: DecisionRecord, status: "current" | "superseded", provenance: Provenance, successor?: string) {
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
