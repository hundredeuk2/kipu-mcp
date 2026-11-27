#!/usr/bin/env node
// CLI entry: the same five operations as the MCP server, plus the goal map, evidence picking, stats, doctor and
// the agent hooks.

import { fileURLToPath } from "node:url";
import { Cli } from "./cli.ts";
import { DecideCommand, DoctorCommand, EvidenceCommand, GraphCommand, ResumeCommand, SearchCommand, StatsCommand, SupersedeCommand, WorkSetCommand } from "./commands/ledger-commands.ts";
import { HookCommand, MapCommand, ViewCommand } from "./commands/host-commands.ts";

const cli = new Cli([
  new WorkSetCommand(),
  new DecideCommand(),
  new SupersedeCommand(),
  new SearchCommand(),
  new ResumeCommand(),
  new GraphCommand(),
  new EvidenceCommand(),
  new StatsCommand(),
  new DoctorCommand(),
  new ViewCommand(fileURLToPath(import.meta.url)),
  new MapCommand(),
  new HookCommand(),
]);

process.exitCode = await cli.run(process.argv.slice(2));
