#!/usr/bin/env node
// CLI: the same five operations as the MCP server, plus evidence picking, stats, doctor and the hook.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CLI_NAME,
  ENV_CLIENT,
  Ledger,
  LedgerError,
  NO_REPO_MESSAGE,
  readUsage,
  renderGoalTree,
  renderResume,
  resolveRoot,
  summarizeUsage,
  WORK_STATUSES,
  type EvidenceInput,
} from "../core/index.ts";
import { sessionStartHook } from "../hook/session-start.ts";
import { stopHook } from "../hook/stop.ts";
import { ENV_NO_BROWSER } from "../name.ts";

const HELP = `${CLI_NAME} — work-context ledger (Markdown in your repository)

Usage:
  ${CLI_NAME} work set [--id ID] [--purpose TEXT] [--status S] [--next TEXT] [--reason TEXT] [--key K]
                [--parent ID] [--replaced-by ID]      ("" clears either)
                [--top-level]                         no goal above it (otherwise: "goal link not recorded")
  ${CLI_NAME} decide --work ID --choice TEXT --reason TEXT --by user|agent
                [--alt TEXT]... [--ref PATH]... [--key K] [evidence]
  ${CLI_NAME} supersede --old ID --choice TEXT --reason TEXT --why TEXT --by user|agent
                [--alt TEXT]... [--ref PATH]... [--key K] [evidence]
  ${CLI_NAME} search [WORDS...] [--path P] [--work ID] [--all] [--kind work|decision] [--limit N]
  ${CLI_NAME} resume [--work ID] [--max-chars N]
  ${CLI_NAME} graph [--json] [--no-activity] [--purpose dev]
                goal map: a tree, or the graph model (contract v1.1) with --json. Reads git log for
                commits per day unless --no-activity. --purpose dev keeps the run out of the usage summary.
  ${CLI_NAME} evidence pick [--contains TEXT] [--client claude-code|codex] [--limit N]
  ${CLI_NAME} evidence check --client claude-code|codex --session S --message M
  ${CLI_NAME} stats
  ${CLI_NAME} doctor [--fix]
  ${CLI_NAME} view               one window for all projects: shows this project's goal map, redraws on change
  ${CLI_NAME} view --snapshot [--input graph.json] [--no-open] [--purpose dev] (or graph --json on stdin)
                an offline file (.${CLI_NAME}/view.html) instead; --input, stdin or --no-open imply it
  ${CLI_NAME} map [--format rows|html] [--since VERSION]
                the goal map for a panel beside the product, as one JSON line: {"status":"unchanged"} when
                the ledger is still at VERSION. rows: terminal text rows (default); html: the map page
  ${CLI_NAME} hook session-start [--format json|text]
  ${CLI_NAME} hook stop       (Claude Code Stop hook: commits in this session whose work was not recorded)

Evidence (for --by user):
  --evidence-client claude-code|codex [--session S --message M] [--quote TEXT]
  --manual-quote TEXT        a quote you confirm yourself

Common: --root DIR (default: the git repository around the current folder), --json
Statuses: ${WORK_STATUSES.join(", ")}`;

interface Args {
  positionals: string[];
  flags: Map<string, string[]>;
}

const BOOLEAN_FLAGS = new Set(["json", "all", "fix", "help", "no-open", "top-level", "no-activity", "snapshot", "serve"]);

function parseArgs(argv: string[]): Args {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
      let value: string;
      if (eq !== -1) value = a.slice(eq + 1);
      else if (BOOLEAN_FLAGS.has(name)) value = "true";
      else {
        const next = argv[i + 1];
        if (next === undefined) throw new UsageError(`--${name} needs a value`);
        value = next;
        i++;
      }
      flags.set(name, [...(flags.get(name) ?? []), value]);
    } else positionals.push(a);
  }
  return { positionals, flags };
}

class UsageError extends Error {}

const one = (args: Args, name: string): string | undefined => args.flags.get(name)?.at(-1);
const many = (args: Args, name: string): string[] | undefined => args.flags.get(name);
const has = (args: Args, name: string) => args.flags.has(name);

function evidenceFrom(args: Args): EvidenceInput[] | undefined {
  const out: EvidenceInput[] = [];
  const client = one(args, "evidence-client");
  if (client) {
    const ev: EvidenceInput = { client };
    const session = one(args, "session");
    const message = one(args, "message");
    const quote = one(args, "quote");
    if (session) ev.session = session;
    if (message) ev.message = message;
    if (quote) ev.quote = quote;
    out.push(ev);
  }
  for (const quote of many(args, "manual-quote") ?? []) out.push({ client: "manual", quote });
  return out.length ? out : undefined;
}

function compact<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

function readStdin(): string {
  if (process.stdin.isTTY) return "";
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

type Out = { json: unknown; text: string; count?: number; tool?: string; purpose?: "dev" };

async function run(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const [cmd, sub] = args.positionals;
  if (!cmd || has(args, "help") || cmd === "help") {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }

  if (cmd === "view" && has(args, "serve")) {
    const { liveDir, startLiveServer, viewPort } = await import("../live/server.ts");
    const server = await startLiveServer({ port: viewPort(), dir: liveDir() });
    process.stdout.write(`http://127.0.0.1:${server.port}/\n`);
    await new Promise(() => {}); // until idle (the server closes itself) or killed
  }

  if (cmd === "hook") {
    if (sub === "stop") {
      const root = one(args, "root");
      const out = await stopHook({ stdin: readStdin(), cwd: process.cwd(), ...(root ? { root } : {}) });
      if (out) process.stdout.write(`${out}\n`);
      return 0;
    }
    if (sub !== "session-start") throw new UsageError("unknown hook (expected: hook session-start | hook stop)");
    const format = one(args, "format") === "text" ? "text" : "json";
    const root = one(args, "root");
    const out = await sessionStartHook({ stdin: readStdin(), cwd: process.cwd(), format, ...(root ? { root } : {}) });
    if (out) process.stdout.write(`${out}\n`);
    return 0;
  }

  const root = resolveRoot(process.cwd(), one(args, "root"));
  if (cmd === "map") {
    // polled every few seconds by panels: one JSON line, no usage log, "no project" is an answer
    const { MAP_FORMATS, readMap } = await import("../live/map.ts");
    const format = one(args, "format") ?? "rows";
    if (!(MAP_FORMATS as readonly string[]).includes(format)) throw new UsageError(`map --format accepts ${MAP_FORMATS.join(" or ")}`);
    const since = one(args, "since");
    const answer = root ? await readMap(root, { format: format as (typeof MAP_FORMATS)[number], ...(since ? { since } : {}) }) : { status: "no_project" };
    process.stdout.write(`${JSON.stringify(answer)}\n`);
    return 0;
  }
  if (!root) {
    process.stderr.write(`${NO_REPO_MESSAGE}\n`);
    return 2;
  }
  const client = process.env[ENV_CLIENT] || "cli";
  const asJson = has(args, "json");

  if (cmd === "view") {
    const { writeView, logViewUsage } = await import("../view/command.ts");
    const input = one(args, "input");
    const purpose = one(args, "purpose");
    if (purpose && purpose !== "dev") throw new UsageError("view --purpose accepts dev");
    let ok = false;
    try {
      const text = input ? readFileSync(input, "utf8") : readStdin();
      // the live window: one window for every project, the goal map of one at a time (a file is a snapshot)
      if (!input && !text.trim() && !has(args, "snapshot") && !has(args, "no-open")) {
        const { defaultStartServer, openLive } = await import("../live/open.ts");
        const live = await openLive(root, {
          startServer: defaultStartServer(fileURLToPath(import.meta.url)),
          ...(process.env[ENV_NO_BROWSER] === "1" ? { openUrl: async () => {} } : {}),
        });
        ok = true;
        const said = live.switched ? "the open window now shows this project" : "opened";
        process.stdout.write(asJson ? `${JSON.stringify(live)}\n` : `${live.url} (${said})\n`);
        return 0;
      }
      const graph = input || text.trim() ? JSON.parse(text) : await new Ledger(root).goalGraph(has(args, "no-activity") ? { activity: false } : {});
      const output = await writeView(root, graph, { open: !has(args, "no-open") });
      ok = true;
      process.stdout.write(asJson ? `${JSON.stringify({ path: output })}\n` : `${output}\n`);
      return 0;
    } finally {
      await logViewUsage(root, ok, { purpose: purpose === "dev" ? "dev" : undefined, client });
    }
  }

  const ledger = new Ledger(root);
  let out: Out;
  try {
    out = await dispatch(ledger, client, cmd, sub, args);
  } catch (error) {
    if (error instanceof LedgerError) {
      const toolName = toolFor(cmd, sub);
      if (toolName) await ledger.logUsage(toolName, client, 0, false);
      if (asJson) process.stdout.write(`${JSON.stringify({ error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) })}\n`);
      else process.stderr.write(`error (${error.code}): ${error.message}\n${error.details ? `${JSON.stringify(error.details, null, 2)}\n` : ""}`);
      return 1;
    }
    throw error;
  }
  if (out.tool) await ledger.logUsage(out.tool, client, out.count ?? 1, true, out.purpose);
  process.stdout.write(asJson ? `${JSON.stringify(out.json, null, 2)}\n` : `${out.text}\n`);
  return 0;
}

function toolFor(cmd: string, sub: string | undefined): string | undefined {
  if (cmd === "work" && sub === "set") return "set_work_context";
  return ({ decide: "record_decision", supersede: "supersede_decision", search: "search_records", resume: "resume_context" } as Record<string, string>)[cmd];
}

async function dispatch(ledger: Ledger, client: string, cmd: string, sub: string | undefined, args: Args): Promise<Out> {
  switch (cmd) {
    case "work": {
      if (sub !== "set") throw new UsageError("expected: work set");
      const r = await ledger.setWorkContext(
        compact({
          work_id: one(args, "id"),
          purpose: one(args, "purpose"),
          status: one(args, "status"),
          next_action: one(args, "next"),
          waiting_on_user: one(args, "waiting"),
          reason: one(args, "reason"),
          request_key: one(args, "key"),
          parent: one(args, "parent"),
          replaced_by: one(args, "replaced-by"),
          top_level: has(args, "top-level") || undefined,
        }),
        client,
      );
      return { tool: "set_work_context", json: r, text: `${r.status}: ${r.work.id} (${r.work.status}) ${r.work.purpose}` };
    }
    case "decide":
    case "supersede": {
      const common = compact({
        choice: one(args, "choice") ?? "",
        reason: one(args, "reason") ?? "",
        decided_by: one(args, "by") ?? "",
        alternatives: many(args, "alt"),
        refs: many(args, "ref"),
        evidence: evidenceFrom(args),
        request_key: one(args, "key"),
      });
      if (cmd === "decide") {
        const r = await ledger.recordDecision({ ...common, work_id: one(args, "work") ?? "" }, client, { manualAllowed: true });
        return { tool: "record_decision", json: r, text: `${r.status}: ${r.decision.id} [${r.decision.provenance}] ${r.decision.choice}` };
      }
      const r = await ledger.supersedeDecision(compact({ ...common, old_id: one(args, "old") ?? "", change_reason: one(args, "why") ?? "", work_id: one(args, "work") }), client, { manualAllowed: true });
      return { tool: "supersede_decision", json: r, text: `${r.status}: ${"old_id" in r ? `${r.old_id} → ` : ""}${r.decision.id} [${r.decision.provenance}] ${r.decision.choice}` };
    }
    case "search": {
      const words = args.positionals.slice(1).join(" ");
      const kind = one(args, "kind");
      const limit = one(args, "limit");
      const r = await ledger.search(
        compact({
          query: words || undefined,
          path: one(args, "path"),
          work_id: one(args, "work"),
          include_history: has(args, "all") || undefined,
          kind: kind === "work" || kind === "decision" ? (kind as "work" | "decision") : undefined,
          limit: limit ? Number(limit) : undefined,
        }),
      );
      const text = r.items.length
        ? r.items
            .map((i) => (i.kind === "decision" ? `${i.id} ${i.status}${i.superseded_by ? `→${i.superseded_by}` : ""} [${i.provenance}] (${i.work}) ${i.choice}` : `${i.id} work ${i.status}: ${i.purpose}`))
            .join("\n")
        : "no records";
      return { tool: "search_records", count: r.items.length, json: r, text: r.warnings ? `${text}\n(skipped ${r.skipped_files} malformed file(s): ${r.warnings.join("; ")})` : text };
    }
    case "resume": {
      const work = one(args, "work");
      const r = await ledger.resume(work ? { work_id: work } : {});
      const max = Number(one(args, "max-chars") ?? 4000);
      return { tool: "resume_context", count: r.found ? 1 : 0, json: r, text: renderResume(r, max) };
    }
    case "graph": {
      const purpose = one(args, "purpose");
      if (purpose !== undefined && purpose !== "dev") throw new UsageError('graph --purpose takes only "dev"');
      const g = await ledger.goalGraph(has(args, "no-activity") ? { activity: false } : {});
      return { tool: "goal_graph", count: g.works.length, json: g, text: renderGoalTree(g), ...(purpose ? { purpose } : {}) };
    }
    case "evidence": {
      if (sub === "pick") {
        const limit = one(args, "limit");
        const r = await ledger.findEvidence(compact({ contains: one(args, "contains"), client: one(args, "client"), limit: limit ? Number(limit) : undefined }));
        const lines = r.messages.map((m) => `${m.client} --session ${m.session} --message ${m.message}  ${m.at}\n    ${m.excerpt}`);
        for (const [c, why] of Object.entries(r.unavailable ?? {})) lines.push(`(${c}: unavailable — ${why})`);
        return { json: r, text: lines.join("\n") || "no user messages found" };
      }
      if (sub === "check") {
        const r = await ledger.checkEvidence(one(args, "client") ?? "", one(args, "session") ?? "", one(args, "message") ?? "");
        const text = r.status === "found" ? `${r.role}  ${r.at}\n${r.excerpt}` : r.status === "unavailable" ? `unavailable: ${r.reason}` : "not found";
        return { json: r, text };
      }
      throw new UsageError("expected: evidence pick | evidence check");
    }
    case "stats": {
      const usage = summarizeUsage(await readUsage(ledger.usageFile));
      const snap = await ledger.load();
      const decisions = [...snap.decisions.values()];
      const records = {
        work: snap.work.size,
        decisions: decisions.length,
        superseded: decisions.filter((d) => d.status === "superseded" || snap.successor.has(d.id)).length,
        decided_by_user: decisions.filter((d) => d.decided_by === "user").length,
        decided_by_agent: decisions.filter((d) => d.decided_by === "agent").length,
        by_client: decisions.reduce<Record<string, number>>((acc, d) => ((acc[d.client] = (acc[d.client] ?? 0) + 1), acc), {}),
        skipped_files: snap.warnings.length,
      };
      const lines = [
        `usage: ${usage.total} calls over ${usage.distinct_days} day(s)${usage.first ? ` (${usage.first.slice(0, 10)} … ${usage.last.slice(0, 10)})` : ""}${usage.dev_excluded ? ` — ${usage.dev_excluded} dev run(s) not counted` : ""}`,
        ...Object.entries(usage.by_tool).map(([t, s]) => `  ${t}: ${s.calls} calls, ${s.days} day(s), empty ${s.empty}, failed ${s.failed}, by client ${JSON.stringify(s.by_client)}`),
        `records: ${records.work} work, ${records.decisions} decisions (${records.superseded} superseded; user ${records.decided_by_user} / agent ${records.decided_by_agent}), by client ${JSON.stringify(records.by_client)}`,
      ];
      return { json: { usage, records }, text: lines.join("\n") };
    }
    case "doctor": {
      const r = await ledger.doctor(has(args, "fix"));
      return { json: r, text: r.issues.length ? `${r.issues.join("\n")}${r.fixed ? `\nfixed ${r.fixed}` : ""}` : "ok" };
    }
    default:
      throw new UsageError(`unknown command "${cmd}" (try --help)`);
  }
}

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof UsageError ? "usage: " : ""}${(error as Error).message}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  },
);
