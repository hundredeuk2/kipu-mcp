// Commands for the hosts around the ledger: the agent hooks and the map a panel polls.
// None of them fails because there is no repository where a ledger command would.

import { resolveRoot } from "../../core/index.ts";
import { SessionStartHook, StopHook, type AgentHook } from "../../hook/hooks.ts";
import { UsageError, type CliArgs } from "../args.ts";
import { CliCommand, type CliIo } from "../command.ts";

export class HookCommand extends CliCommand {
  readonly name = "hook";
  readonly usage = ["hook session-start [--format json|text]", "hook stop       (Stop hook, Claude Code and Codex: commits in this session whose work was not recorded)"];
  readonly #hooks: Map<string, AgentHook>;

  constructor(hooks: readonly AgentHook[] = [new SessionStartHook(), new StopHook()]) {
    super();
    this.#hooks = new Map(hooks.map((h) => [h.event, h]));
  }

  async execute(args: CliArgs, io: CliIo): Promise<number> {
    const hook = this.#hooks.get(args.sub ?? "");
    if (!hook) throw new UsageError(`unknown hook (expected: ${[...this.#hooks.keys()].map((e) => `hook ${e}`).join(" | ")})`);
    const root = args.one("root");
    const out = await hook.run({ stdin: io.stdin(), cwd: io.cwd, format: args.one("format") === "text" ? "text" : "json", ...(root ? { root } : {}) });
    if (out) io.out(`${out}\n`);
    return 0;
  }
}

export class MapCommand extends CliCommand {
  readonly name = "map";
  readonly usage = [
    "map [--format rows|html] [--since VERSION]",
    '              the goal map for a panel beside the product, as one JSON line: {"status":"unchanged"} when',
    "              the ledger is still at VERSION. rows: terminal text rows (default); html: the map page",
  ];

  // polled every few seconds by panels: one JSON line, no usage log, "no project" is an answer
  async execute(args: CliArgs, io: CliIo): Promise<number> {
    const { MapReader, MAP_FORMATS } = await import("../../live/map.ts");
    const format = args.one("format") ?? "rows";
    if (!(MAP_FORMATS as readonly string[]).includes(format)) throw new UsageError(`map --format accepts ${MAP_FORMATS.join(" or ")}`);
    const root = resolveRoot(io.cwd, args.one("root"), io.env);
    const since = args.one("since");
    const answer = root ? await new MapReader(root).read({ format: format as (typeof MAP_FORMATS)[number], ...(since ? { since } : {}) }) : { status: "no_project" };
    io.out(`${JSON.stringify(answer)}\n`);
    return 0;
  }
}
