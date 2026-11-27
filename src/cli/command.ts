// A CLI command. Each one says how it is written (usage lines for --help) and does its work; LedgerCommand adds
// what every command on the ledger shares: the repository, the client label, the usage log, errors and output.

import { readFileSync } from "node:fs";
import { ENV_CLIENT, Ledger, LedgerError, NO_REPO_MESSAGE, resolveRoot } from "../core/index.ts";
import type { CliArgs } from "./args.ts";

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  /** piped input, "" for a terminal */
  stdin(): string;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export const processIo: CliIo = {
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  stdin: () => {
    if (process.stdin.isTTY) return "";
    try {
      return readFileSync(0, "utf8");
    } catch {
      return "";
    }
  },
  cwd: process.cwd(),
  env: process.env,
};

export abstract class CliCommand {
  /** the first word on the command line */
  abstract readonly name: string;
  /** lines for --help, each starting after the program name */
  abstract readonly usage: readonly string[];
  /** Run it; the answer is the exit code. */
  abstract execute(args: CliArgs, io: CliIo): Promise<number>;
}

/** What a ledger command answers: JSON for --json, text otherwise, and how to log it. */
export interface CommandResult {
  json: unknown;
  text: string;
  /** the MCP tool this command stands for, logged to the usage file (none: not logged) */
  tool?: string;
  count?: number;
  purpose?: "dev";
}

export abstract class LedgerCommand extends CliCommand {
  /** the tool logged when the command fails (a successful run names it in its result) */
  readonly tool: string | undefined = undefined;

  protected abstract run(ledger: Ledger, args: CliArgs, client: string): Promise<CommandResult>;

  async execute(args: CliArgs, io: CliIo): Promise<number> {
    const root = resolveRoot(io.cwd, args.one("root"), io.env);
    if (!root) {
      io.err(`${NO_REPO_MESSAGE}\n`);
      return 2;
    }
    const client = io.env[ENV_CLIENT] || "cli";
    const asJson = args.has("json");
    const ledger = new Ledger(root);
    let out: CommandResult;
    try {
      out = await this.run(ledger, args, client);
    } catch (error) {
      if (!(error instanceof LedgerError)) throw error;
      if (this.tool) await ledger.logUsage(this.tool, client, 0, false);
      if (asJson) io.out(`${JSON.stringify({ error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) })}\n`);
      else io.err(`error (${error.code}): ${error.message}\n${error.details ? `${JSON.stringify(error.details, null, 2)}\n` : ""}`);
      return 1;
    }
    if (out.tool) await ledger.logUsage(out.tool, client, out.count ?? 1, true, out.purpose);
    io.out(asJson ? `${JSON.stringify(out.json, null, 2)}\n` : `${out.text}\n`);
    return 0;
  }
}
