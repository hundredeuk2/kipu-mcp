// Who decided: checking cited evidence against the session logs when a decision is written (EvidenceResolver),
// and what that claim is worth when it is read later (ProvenanceJudge). Both read logs through SessionLogs only.

import { LedgerError } from "./errors.ts";
import type { Clock, ScopeSource } from "./clock.ts";
import { Decision } from "./domain/decision.ts";
import type { DecisionRecord, EvidenceRecord, Provenance } from "./domain/records.ts";
import type { Lookup } from "./logs/session-log.ts";
import type { SessionLogs } from "./logs/session-logs.ts";
import { normalizeForMatch, safeQuote, textHash } from "./text.ts";

export interface EvidenceInput {
  client: string;
  session?: string;
  message?: string;
  quote?: string;
}

export interface WriteOptions {
  /** `manual` evidence counts as human-confirmed only through the CLI */
  manualAllowed?: boolean;
}

/** Evidence as stored, plus how its check came out (said back to the caller, not stored). */
export type CheckedEvidence = EvidenceRecord & { check: string };

export class EvidenceResolver {
  readonly #logs: SessionLogs;
  readonly #scopes: ScopeSource;
  readonly #clock: Clock;

  constructor(logs: SessionLogs, scopes: ScopeSource, clock: Clock) {
    this.#logs = logs;
    this.#scopes = scopes;
    this.#clock = clock;
  }

  /** Check each cited message: in this project, said by the user, in a person's session, with the quoted words. */
  async resolve(inputs: EvidenceInput[] | undefined, opts: WriteOptions): Promise<CheckedEvidence[]> {
    if (inputs === undefined) return [];
    if (!Array.isArray(inputs) || inputs.length > 5) LedgerError.invalid("evidence must be a list of at most 5 items");
    const out: CheckedEvidence[] = [];
    const scope = this.#scopes.scope();
    for (const ev of inputs) {
      const at = this.#clock.now().toISOString();
      const quoteIn = ev.quote !== undefined ? safeQuote(String(ev.quote)) : "";
      if (ev.client === "manual") {
        if (!quoteIn) LedgerError.invalid("manual evidence needs a quote");
        const ok = opts.manualAllowed === true;
        out.push({ client: "manual", session: "", message: "", role: "", quote: quoteIn, verified: ok, checked_at: at, via: ok ? "cli" : "", text_hash: "", check: ok ? "manual" : "manual_needs_cli" });
        continue;
      }
      if (!this.#logs.has(ev.client)) LedgerError.invalid(`evidence client must be one of ${[...this.#logs.clients, "manual"].join(", ")}`);
      const client = ev.client;
      if (scope.problem) {
        if (!ev.quote && !(ev.session && ev.message)) LedgerError.invalid("evidence needs session and message ids, or a quote of the user's message");
        out.push({ client, session: ev.session ?? "", message: ev.message ?? "", role: "", quote: quoteIn, verified: false, checked_at: at, via: "log", text_hash: "", check: `unavailable: ${scope.problem}` });
        continue;
      }
      if (ev.session && ev.message) {
        const found = await this.#logs.find(client, scope, ev.session, ev.message);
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
      if (!ev.quote) LedgerError.invalid("evidence needs session and message ids, or a quote of the user's message");
      const byQuote = (humanOnly: boolean) => this.#logs.list(client, scope, { contains: String(ev.quote), limit: 1, maxSessions: 20, humanOnly });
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

  /** decided_by "user" stands only on evidence that checked out. */
  static requireProvenance(decidedBy: string, evidence: CheckedEvidence[]): void {
    if (decidedBy !== "user" && decidedBy !== "agent") LedgerError.invalid("decided_by must be 'user' or 'agent'");
    if (decidedBy === "user" && !evidence.some((e) => e.verified)) {
      throw new LedgerError(
        "provenance_unverified",
        "decided_by 'user' needs evidence that resolves to the user's own message in a session log (see find_evidence), or manual evidence entered through the CLI. Otherwise record it with decided_by 'agent'.",
        { evidence: evidence.map((e) => ({ client: e.client, session: e.session, message: e.message, check: e.check })) },
      );
    }
  }

  static stored(e: CheckedEvidence): EvidenceRecord {
    const { check: _check, ...rest } = e;
    return rest;
  }

  static brief(e: CheckedEvidence) {
    return { client: e.client, check: e.check };
  }
}

/** One read's judgments: the settings are read once and each cited message is looked up once. */
export class ProvenanceReading {
  readonly #logs: SessionLogs;
  readonly #scope: ReturnType<ScopeSource["scope"]>;
  readonly #cache = new Map<string, Promise<Lookup>>();

  constructor(logs: SessionLogs, scope: ReturnType<ScopeSource["scope"]>) {
    this.#logs = logs;
    this.#scope = scope;
  }

  /**
   * What a "who decided" claim is worth now, not what the file says:
   * - user·log: seal intact and a cited log message still checks out (this project, role user, same text)
   * - user·manual: seal intact and the evidence is a quote a person entered through the CLI
   * - user·unconfirmed: seal intact, but the cited logs cannot be read any more (pruned, moved, new format)
   * - user·unverified: no seal, broken seal, or the log contradicts the evidence
   */
  async of(d: DecisionRecord): Promise<Provenance> {
    if (d.decided_by === "agent") return "agent";
    if (!Decision.from(d).sealIntact) return "user·unverified";
    const scope = this.#scope;
    let unconfirmed = false;
    for (const e of d.evidence) {
      if (!e.verified || !this.#logs.has(e.client) || !e.session || !e.message || !e.text_hash) continue;
      if (scope.problem) {
        unconfirmed = true; // the settings that decide which sessions count cannot be read
        continue;
      }
      const key = `${e.client}\0${e.session}\0${e.message}`;
      let pending = this.#cache.get(key);
      if (!pending) {
        pending = this.#logs.find(e.client, scope, e.session, e.message);
        this.#cache.set(key, pending);
      }
      const found = await pending;
      // a message from a session outside human_session_paths contradicts "the user decided", like another project
      if (found.status === "found" && found.msg.role === "user" && textHash(found.msg.text) === e.text_hash && scope.isHuman(found.msg.cwd)) return "user·log";
      if (found.status === "unavailable" || found.status === "no_session") unconfirmed = true;
    }
    if (d.evidence.some((e) => e.verified && e.client === "manual" && e.via === "cli")) return "user·manual";
    return unconfirmed ? "user·unconfirmed" : "user·unverified";
  }
}

export class ProvenanceJudge {
  readonly #logs: SessionLogs;
  readonly #scopes: ScopeSource;

  constructor(logs: SessionLogs, scopes: ScopeSource) {
    this.#logs = logs;
    this.#scopes = scopes;
  }

  /** Start one read: judgments share its settings and lookups. */
  reading(): ProvenanceReading {
    return new ProvenanceReading(this.#logs, this.#scopes.scope());
  }
}
