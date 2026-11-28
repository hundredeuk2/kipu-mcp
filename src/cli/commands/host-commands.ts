// Commands for the hosts around the ledger: the agent hooks, the map a panel polls, and the browser view.
// None of them fails because there is no repository where a ledger command would.

import { readFileSync } from "node:fs";
import { CLI_NAME, ENV_CLIENT, ENV_NO_BROWSER, Ledger, NO_REPO_MESSAGE, resolveRoot } from "../../core/index.ts";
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

export class ViewCommand extends CliCommand {
  readonly name = "view";
  readonly usage = [
    "view               one window for all projects: shows this project's goal map, redraws on change",
    "view --snapshot [--input graph.json] [--no-open] [--purpose dev] (or graph --json on stdin)",
    `              an offline file (.${CLI_NAME}/view.html) instead; --input, stdin or --no-open imply it`,
  ];
  /** the CLI's own entry file: the live window server is this CLI run with `view --serve` */
  readonly #entry: string;

  constructor(entry: string) {
    super();
    this.#entry = entry;
  }

  async execute(args: CliArgs, io: CliIo): Promise<number> {
    if (args.has("serve")) {
      const { liveDir, startLiveServer, viewPort } = await import("../../live/server.ts");
      const server = await startLiveServer({ port: viewPort(), dir: liveDir() });
      io.out(`http://127.0.0.1:${server.port}/\n`);
      await new Promise(() => {}); // until idle (the server closes itself) or killed
    }
    const root = resolveRoot(io.cwd, args.one("root"), io.env);
    if (!root) {
      io.err(`${NO_REPO_MESSAGE}\n`);
      return 2;
    }
    const client = io.env[ENV_CLIENT] || "cli";
    const asJson = args.has("json");
    const { writeView, logViewUsage } = await import("../../view/command.ts");
    const input = args.one("input");
    const purpose = args.one("purpose");
    if (purpose && purpose !== "dev") throw new UsageError("view --purpose accepts dev");
    let ok = false;
    try {
      const text = input ? readFileSync(input, "utf8") : io.stdin();
      // the live window: one window for every project, the goal map of one at a time (a file is a snapshot)
      if (!input && !text.trim() && !args.has("snapshot") && !args.has("no-open")) {
        const { defaultStartServer, openLive } = await import("../../live/open.ts");
        const live = await openLive(root, {
          startServer: defaultStartServer(this.#entry),
          ...(io.env[ENV_NO_BROWSER] === "1" ? { openUrl: async () => {} } : {}),
        });
        ok = true;
        const said = live.switched ? "the open window now shows this project" : "opened";
        io.out(asJson ? `${JSON.stringify(live)}\n` : `${live.url} (${said})\n`);
        return 0;
      }
      const graph = input || text.trim() ? JSON.parse(text) : await new Ledger(root).goalGraph(args.has("no-activity") ? { activity: false } : {});
      const output = await writeView(root, graph, { open: !args.has("no-open") });
      ok = true;
      io.out(asJson ? `${JSON.stringify({ path: output })}\n` : `${output}\n`);
      return 0;
    } finally {
      await logViewUsage(root, ok, { purpose: purpose === "dev" ? "dev" : undefined, client });
    }
  }
}
