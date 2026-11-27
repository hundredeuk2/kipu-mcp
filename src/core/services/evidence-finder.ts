// find_evidence and `evidence check`: the user's own recent messages in this project's sessions, to cite as the
// evidence of a decision the user made, and a look at one cited message.

import { Briefs, READ_LIMITS } from "../briefs.ts";
import type { ScopeSource } from "../clock.ts";
import type { SessionLogs } from "../logs/session-logs.ts";
import { safeQuote } from "../text.ts";

export class EvidenceFinder {
  readonly #logs: SessionLogs;
  readonly #scopes: ScopeSource;

  constructor(logs: SessionLogs, scopes: ScopeSource) {
    this.#logs = logs;
    this.#scopes = scopes;
  }

  async find(input: { contains?: string; client?: string; limit?: number }) {
    const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 8)), 20);
    if (input.client !== undefined) this.#logs.source(input.client);
    const clients = input.client ? [input.client] : this.#logs.clients;
    const all: Array<{ client: string; session: string; message: string; at: string; excerpt: string }> = [];
    const unavailable: Record<string, string> = {};
    const scope = this.#scopes.scope();
    if (scope.problem) return { messages: all, unavailable: Object.fromEntries(clients.map((c) => [c, scope.problem!])) };
    const humanOnly = scope.human !== null;
    for (const client of clients) {
      const listing = await this.#logs.list(client, scope, { ...(input.contains ? { contains: input.contains } : {}), limit, humanOnly });
      if (listing.status === "unavailable") {
        unavailable[client] = listing.reason;
        continue;
      }
      if (listing.skipped) unavailable[client] = listing.skipped;
      for (const m of listing.messages) all.push({ client, session: m.session, message: m.message, at: Briefs.clip(m.at, READ_LIMITS.stamp), excerpt: safeQuote(m.text, 120) });
    }
    all.sort((a, b) => b.at.localeCompare(a.at));
    return { messages: all.slice(0, limit), ...(humanOnly ? { human_sessions_only: true } : {}), ...(Object.keys(unavailable).length ? { unavailable } : {}) };
  }

  async check(client: string, session: string, message: string) {
    this.#logs.source(client);
    const scope = this.#scopes.scope();
    if (scope.problem) return { status: "unavailable" as const, reason: scope.problem };
    const found = await this.#logs.find(client, scope, session, message);
    if (found.status === "found") {
      const human = scope.human === null ? {} : { human_session: scope.isHuman(found.msg.cwd) };
      return { status: "found" as const, role: found.msg.role, at: found.msg.at, excerpt: safeQuote(found.msg.text), ...human };
    }
    return found;
  }
}
