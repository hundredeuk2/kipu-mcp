// The command line: finds the command named first and runs it. A new command is a new CliCommand in the list
// given to Cli; --help is built from each command's own usage lines.

import { CLI_NAME, WORK_STATUSES } from "../core/index.ts";
import { CliArgs, UsageError } from "./args.ts";
import { processIo, type CliCommand, type CliIo } from "./command.ts";

export class Cli {
  readonly #commands: Map<string, CliCommand>;

  constructor(commands: readonly CliCommand[]) {
    this.#commands = new Map(commands.map((c) => [c.name, c]));
  }

  help(): string {
    // a usage line that starts with spaces continues the one above it
    const lines = [...this.#commands.values()].flatMap((c) => c.usage.map((u) => (u.startsWith(" ") ? `  ${u}` : `  ${CLI_NAME} ${u}`)));
    return `${CLI_NAME} — work-context ledger (Markdown in your repository)

Usage:
${lines.join("\n")}

Evidence (for --by user):
  --evidence-client claude-code|codex [--session S --message M] [--quote TEXT]
  --manual-quote TEXT        a quote you confirm yourself

Common: --root DIR (default: the git repository around the current folder), --json
Statuses: ${WORK_STATUSES.join(", ")}`;
  }

  /** Run one command line; the answer is the exit code (2 for a usage mistake). */
  async run(argv: string[], io: CliIo = processIo): Promise<number> {
    try {
      const args = CliArgs.parse(argv);
      const name = args.command;
      if (!name || name === "help" || args.has("help")) {
        io.out(`${this.help()}\n`);
        return 0;
      }
      const command = this.#commands.get(name);
      if (!command) throw new UsageError(`unknown command "${name}" (try --help)`);
      return await command.execute(args, io);
    } catch (error) {
      io.err(`${error instanceof UsageError ? "usage: " : ""}${(error as Error).message}\n`);
      return error instanceof UsageError ? 2 : 1;
    }
  }
}
