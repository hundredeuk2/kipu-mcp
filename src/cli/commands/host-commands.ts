// Commands for the hosts around the ledger: the agent hooks and the map a panel polls.
// None of them fails because there is no repository where a ledger command would.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { findRepoRoot, NO_REPO_MESSAGE, resolveRoot } from "../../core/index.ts";
import { CLI_NAME, ENV_CLIENT, ENV_ROOT, MCP_SERVER_NAME, PACKAGE_NAME, WORK_TRAILER } from "../../name.ts";
import { SessionStartHook, StopHook, type AgentHook } from "../../hook/hooks.ts";
import { UsageError, type CliArgs } from "../args.ts";
import { CliCommand, type CliIo } from "../command.ts";
import { ProjectSetup, SetupError, type SetupClient } from "../setup.ts";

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
    "map [--format rows] [--since VERSION]",
    '              the goal map for a panel beside the product, as one JSON line: {"status":"unchanged"} when',
    "              the ledger is still at VERSION: the map as terminal text rows",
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

export class InitCommand extends CliCommand {
  readonly name = "init";
  readonly usage = [
    "init [--client claude|codex|all] [--shared] [--with-stop] [--dry-run]",
    "              set this repository up: the agent instructions (CLAUDE.md / AGENTS.md) and the session-start hook",
    "              (also after a compaction); --shared puts Claude Code's in the committed settings.json; --with-stop",
    `              adds the Stop hook, which checks commits that name a work with the ${WORK_TRAILER} trailer`,
  ];

  async execute(args: CliArgs, io: CliIo): Promise<number> {
    // the files clients read live in this checkout, even a linked worktree (whose ledger is the main checkout's)
    const given = args.one("root") || io.env[ENV_ROOT];
    const root = given ? resolve(io.cwd, given) : findRepoRoot(io.cwd);
    if (!root) {
      io.err(`${NO_REPO_MESSAGE}\n`);
      return 2;
    }
    if (!existsSync(root)) {
      io.err(`error: ${root} does not exist\n`);
      return 2;
    }
    const client = args.one("client") ?? "claude";
    if (client !== "claude" && client !== "codex" && client !== "all") throw new UsageError("init --client accepts claude, codex or all");
    const setup = new ProjectSetup(root, { client: client as SetupClient, shared: args.has("shared"), path: io.env.PATH ?? io.env.Path, claudeConfig: io.env.CLAUDE_CONFIG_DIR || join(io.env.HOME ?? io.env.USERPROFILE ?? homedir(), ".claude"), platform: process.platform, withStop: args.has("with-stop") });
    let changes;
    try {
      changes = args.has("dry-run") ? setup.plan() : await setup.apply(root);
    } catch (error) {
      if (!(error instanceof SetupError)) throw error;
      io.err(`error: ${error.message}\n`);
      return 1;
    }
    const verb = { create: args.has("dry-run") ? "would create" : "created", update: args.has("dry-run") ? "would update" : "updated", unchanged: "unchanged" } as const;
    const lines = changes.map((c) => `${verb[c.action].padEnd(13)}${c.path} — ${c.note}`);
    const server = `npx -y ${PACKAGE_NAME}`;
    const plugin = changes.some((c) => c.plugin)
    if (client !== "codex" && !plugin) lines.push("", `Claude Code: connect the server once if you have not (claude mcp add --transport stdio --scope local ${MCP_SERVER_NAME} -- ${server}); new sessions pick up the hooks.`);
    if (client !== "claude") lines.push("", `Codex: add the server (codex mcp add ${MCP_SERVER_NAME} -- ${server}) and trust its hooks in /hooks (in the ChatGPT app: Review hooks); Codex skips hooks it has not been told to trust.`);
    if (setup.cli !== CLI_NAME) lines.push("", `The hooks run ${setup.cli}. Install it once (npm install -g ${PACKAGE_NAME}) so they start without npx resolving the package each time, then run init again: it switches them over.`);
    io.out(`${lines.join("\n")}\n`);
    return 0;
  }
}

export class WatchCommand extends CliCommand {
  readonly name = "watch";
  readonly usage = [
    "watch [--once] [--no-color]",
    "              the goal map on this terminal, kept current: ↑↓ move, Enter opens a record, f folds next actions,",
    "              PgUp/PgDn page, q quits; --once (or output that is not a terminal, or TERM=dumb) prints it once",
  ];

  async execute(args: CliArgs, io: CliIo): Promise<number> {
    const root = resolveRoot(io.cwd, args.one("root"), io.env);
    if (!root) {
      io.err(`${NO_REPO_MESSAGE}\n`);
      return 2;
    }
    const [{ Ledger }, { MapReader }, { MapWatch, ProcessTerminal }, { AnsiPalette, PlainPalette, renderFrame }] = await Promise.all([import("../../core/index.ts"), import("../../live/map.ts"), import("../../live/watch.ts"), import("../../view/frame.ts")]);
    const ledger = new Ledger(root);
    const reader = new MapReader(root, ledger);
    const tty = !!process.stdout.isTTY && !!process.stdin.isTTY;
    const color = tty && !args.has("no-color") && !io.env.NO_COLOR && io.env.TERM !== "dumb";
    const palette = color ? new AnsiPalette(/truecolor|24bit/i.test(io.env.COLORTERM ?? "")) : new PlainPalette();
    if (args.has("once") || !tty || io.env.TERM === "dumb") {
      const answer = await reader.read({ format: "rows" });
      if (answer.status !== "ok") return 1;
      const columns = process.stdout.columns || Number(io.env.COLUMNS) || 100;
      const frame = renderFrame({ root: answer.root, rows: answer.rows, waiting: answer.waiting }, { columns, rows: Infinity, folded: true, offset: 0, selected: -1, open: null }, palette);
      io.out(`${frame.lines.join("\n")}\n`);
      return 0;
    }
    const client = io.env[ENV_CLIENT] || "cli";
    await new MapWatch(reader, ledger, new ProcessTerminal(), palette, { log: (tool) => ledger.logUsage(tool, client, 1, true) }).run();
    return 0;
  }
}
