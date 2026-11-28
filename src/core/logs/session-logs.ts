// Every AI client whose logs can back a "the user decided" claim, by client name. Reading a new client's logs is a
// new SessionLogSource passed in here; what asks for a source does not change. Offering it to callers also means
// adding its name to LOG_CLIENTS, which the tool schemas and the CLI help list.

import { LedgerError } from "../errors.ts";
import type { ProjectScope } from "../scope.ts";
import { ClaudeCodeLogs } from "./claude-code.ts";
import { CodexLogs } from "./codex.ts";
import { logEnvFrom, type Compaction, type CompactionOptions, type ListOptions, type Listing, type LogClient, type LogEnv, type Lookup, type SessionLogSource } from "./session-log.ts";

export class SessionLogs {
  readonly #sources: Map<string, SessionLogSource>;

  constructor(sources: readonly SessionLogSource[]) {
    this.#sources = new Map(sources.map((s) => [s.client, s]));
  }

  /** The built-in clients, reading the folders in `env` (default: CLAUDE_CONFIG_DIR / CODEX_HOME or home). */
  static fromEnv(env: LogEnv = logEnvFrom()): SessionLogs {
    return new SessionLogs([new ClaudeCodeLogs(env.claudeDir), new CodexLogs(env.codexDir)]);
  }

  get clients(): LogClient[] {
    return [...this.#sources.keys()] as LogClient[];
  }

  has(client: string): client is LogClient {
    return this.#sources.has(client);
  }

  source(client: string): SessionLogSource {
    const s = this.#sources.get(client);
    if (!s) LedgerError.invalid(`client must be one of ${this.clients.join(", ")}`);
    return s;
  }

  find(client: string, scope: ProjectScope | string, session: string, message: string): Promise<Lookup> {
    return this.source(client).find(scope, session, message);
  }

  list(client: string, scope: ProjectScope | string, opts: ListOptions = {}): Promise<Listing> {
    return this.source(client).list(scope, opts);
  }

  /** Compactions of this project's sessions in every client, oldest first. */
  async compactions(scope: ProjectScope | string, opts: CompactionOptions = {}): Promise<Compaction[]> {
    const all = await Promise.all([...this.#sources.values()].map((s) => s.compactions(scope, opts)));
    return all.flat().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }
}
