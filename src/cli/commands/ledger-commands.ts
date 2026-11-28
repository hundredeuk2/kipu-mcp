// Commands on the ledger's records: the five MCP operations, the goal map, evidence, stats and doctor.

import { LedgerError, renderGoalTree, renderResume, summarizeUsage, type Ledger, type RecordDetailResult } from "../../core/index.ts";
import { CliArgs, UsageError } from "../args.ts";
import { LedgerCommand, type CommandResult } from "../command.ts";

export class WorkSetCommand extends LedgerCommand {
  readonly name = "work";
  override readonly tool = "set_work_context";
  readonly usage = [
    "work set [--id ID] [--purpose TEXT] [--status S] [--next TEXT] [--waiting TEXT] [--reason TEXT] [--key K]",
    '              [--parent ID] [--replaced-by ID]      ("" clears either)',
    '              [--top-level]                         no goal above it (otherwise: "goal link not recorded")',
  ];

  protected async run(ledger: Ledger, args: CliArgs, client: string): Promise<CommandResult> {
    if (args.sub !== "set") throw new UsageError("expected: work set");
    const r = await ledger.setWorkContext(
      CliArgs.compact({
        work_id: args.one("id"),
        purpose: args.one("purpose"),
        status: args.one("status"),
        next_action: args.one("next"),
        waiting_on_user: args.one("waiting"),
        reason: args.one("reason"),
        request_key: args.one("key"),
        parent: args.one("parent"),
        replaced_by: args.one("replaced-by"),
        top_level: args.has("top-level") || undefined,
      }),
      client,
    );
    return { tool: this.tool, json: r, text: `${r.status}: ${r.work.id} (${r.work.status}) ${r.work.purpose}` };
  }
}

/** What decide and supersede share: the decision's fields and its evidence. */
abstract class DecisionCommand extends LedgerCommand {
  protected fields(args: CliArgs) {
    return CliArgs.compact({
      choice: args.one("choice") ?? "",
      reason: args.one("reason") ?? "",
      decided_by: args.one("by") ?? "",
      alternatives: args.many("alt"),
      refs: args.many("ref"),
      evidence: args.evidence(),
      request_key: args.one("key"),
    });
  }
}

export class DecideCommand extends DecisionCommand {
  readonly name = "decide";
  override readonly tool = "record_decision";
  readonly usage = ["decide --work ID --choice TEXT --reason TEXT --by user|agent", "              [--alt TEXT]... [--ref PATH]... [--key K] [evidence]"];

  protected async run(ledger: Ledger, args: CliArgs, client: string): Promise<CommandResult> {
    const r = await ledger.recordDecision({ ...this.fields(args), work_id: args.one("work") ?? "" }, client, { manualAllowed: true });
    return { tool: this.tool, json: r, text: `${r.status}: ${r.decision.id} [${r.decision.provenance}] ${r.decision.choice}` };
  }
}

export class SupersedeCommand extends DecisionCommand {
  readonly name = "supersede";
  override readonly tool = "supersede_decision";
  readonly usage = ["supersede --old ID --choice TEXT --reason TEXT --why TEXT --by user|agent", "              [--alt TEXT]... [--ref PATH]... [--key K] [evidence]"];

  protected async run(ledger: Ledger, args: CliArgs, client: string): Promise<CommandResult> {
    const r = await ledger.supersedeDecision(CliArgs.compact({ ...this.fields(args), old_id: args.one("old") ?? "", change_reason: args.one("why") ?? "", work_id: args.one("work") }), client, { manualAllowed: true });
    return { tool: this.tool, json: r, text: `${r.status}: ${"old_id" in r ? `${r.old_id} → ` : ""}${r.decision.id} [${r.decision.provenance}] ${r.decision.choice}` };
  }
}

export class SearchCommand extends LedgerCommand {
  readonly name = "search";
  override readonly tool = "search_records";
  readonly usage = ["search [WORDS...] [--path P] [--work ID] [--all] [--kind work|decision] [--limit N]"];

  protected async run(ledger: Ledger, args: CliArgs): Promise<CommandResult> {
    const words = args.positionals.slice(1).join(" ");
    const kind = args.one("kind");
    const limit = args.one("limit");
    const r = await ledger.search(
      CliArgs.compact({
        query: words || undefined,
        path: args.one("path"),
        work_id: args.one("work"),
        include_history: args.has("all") || undefined,
        kind: kind === "work" || kind === "decision" ? (kind as "work" | "decision") : undefined,
        limit: limit ? Number(limit) : undefined,
      }),
    );
    const text = r.items.length
      ? r.items.map((i) => (i.kind === "decision" ? `${i.id} ${i.status}${i.superseded_by ? `→${i.superseded_by}` : ""} [${i.provenance}] (${i.work}) ${i.choice}` : `${i.id} work ${i.status}: ${i.purpose}`)).join("\n")
      : "no records";
    return { tool: this.tool, count: r.items.length, json: r, text: r.warnings ? `${text}\n(skipped ${r.skipped_files} malformed file(s): ${r.warnings.join("; ")})` : text };
  }
}

export class ShowCommand extends LedgerCommand {
  readonly name = "show";
  override readonly tool = "search_records";
  readonly usage = ["show ID [--kind work|decision] [--json]", "              one decision or work in full: reason, alternatives, evidence, replacements; or state and history"];

  protected async run(ledger: Ledger, args: CliArgs): Promise<CommandResult> {
    const id = args.positionals[1];
    if (!id) throw new UsageError("show needs a decision or work id");
    const kind = args.one("kind");
    if (kind !== undefined && kind !== "work" && kind !== "decision") throw new UsageError("show --kind accepts work or decision");
    const r = await ledger.show(id, kind);
    if (!r) throw new LedgerError((kind ?? (id.startsWith("d-") ? "decision" : "work")) === "decision" ? "unknown_decision" : "unknown_work", `no decision or work ${id}`);
    return { tool: this.tool, count: 1, json: r, text: ShowCommand.render(r) };
  }

  static render(r: RecordDetailResult): string {
    const lines: string[] = [];
    const add = (label: string, value: string) => value && lines.push(`${label.padEnd(13)}${value}`);
    if (r.kind === "decision") {
      lines.push(`${r.id} · decision ${r.status} · ${r.work}`);
      add("choice", r.choice);
      add("reason", r.reason);
      add("changed for", r.change_reason);
      add("alternatives", r.alternatives.join(" · "));
      add("files", r.refs.join(" · "));
      add("decided by", `${r.provenance} (${r.client}, ${r.created_at})`);
      for (const e of r.evidence) add("evidence", `${e.client}${e.session ? ` ${e.session}` : ""}${e.message ? ` / ${e.message}` : ""}${e.quote ? ` — "${e.quote}"` : ""}`);
      if (r.chain.length > 1) add("chain", `${r.chain_omitted.before ? `(${r.chain_omitted.before} older)  →  ` : ""}${r.chain.map((c) => `${c.id === r.id ? "▸ " : ""}${c.choice} (${c.id}, ${c.status})`).join("  →  ")}${r.chain_omitted.after ? `  →  (${r.chain_omitted.after} newer)` : ""}`);
    } else {
      lines.push(`${r.id} · work ${r.status}`);
      add("purpose", r.purpose);
      add("next", r.next_action);
      add("waiting", r.waiting_on_user);
      add("goal", r.parent);
      add("replaced by", r.replaced_by);
      add("since", `${r.created_at} · updated ${r.updated_at}`);
      for (const d of r.decisions) add("decision", `${d.id} [${d.provenance}] ${d.choice}`);
      if (r.decisions_omitted) lines.push(`(${r.decisions_omitted} older decision(s) in force not shown)`);
      if (r.history_omitted) lines.push(`(${r.history_omitted} older change(s) not shown)`);
      for (const h of r.history) add(h.at.slice(5, 16).replace("T", " "), `${h.field}: ${h.from || "∅"} → ${h.to || "∅"}${h.reason ? ` — ${h.reason}` : ""}`);
    }
    return lines.join("\n");
  }
}

export class ResumeCommand extends LedgerCommand {
  readonly name = "resume";
  override readonly tool = "resume_context";
  readonly usage = ["resume [--work ID] [--max-chars N]"];

  protected async run(ledger: Ledger, args: CliArgs): Promise<CommandResult> {
    const work = args.one("work");
    const r = await ledger.resume(work ? { work_id: work } : {});
    const max = Number(args.one("max-chars") ?? 4000);
    return { tool: this.tool, count: r.found ? 1 : 0, json: r, text: renderResume(r, max) };
  }
}

export class GraphCommand extends LedgerCommand {
  readonly name = "graph";
  readonly usage = [
    "graph [--json] [--no-activity] [--no-compactions] [--purpose dev]",
    "              goal map: a tree, or the graph model (contract v1.1) with --json. Reads git log for",
    "              commits per day unless --no-activity, and session logs for compactions unless --no-compactions.",
    "              --purpose dev keeps the run out of the usage summary.",
  ];

  protected async run(ledger: Ledger, args: CliArgs): Promise<CommandResult> {
    const purpose = args.one("purpose");
    if (purpose !== undefined && purpose !== "dev") throw new UsageError('graph --purpose takes only "dev"');
    const g = await ledger.goalGraph({ ...(args.has("no-activity") ? { activity: false } : {}), ...(args.has("no-compactions") ? { compactions: false } : {}) });
    return { tool: "goal_graph", count: g.works.length, json: g, text: renderGoalTree(g), ...(purpose ? { purpose } : {}) };
  }
}

export class EvidenceCommand extends LedgerCommand {
  readonly name = "evidence";
  readonly usage = ["evidence pick [--contains TEXT] [--client claude-code|codex] [--limit N]", "evidence check --client claude-code|codex --session S --message M"];

  protected async run(ledger: Ledger, args: CliArgs): Promise<CommandResult> {
    if (args.sub === "pick") {
      const limit = args.one("limit");
      const r = await ledger.findEvidence(CliArgs.compact({ contains: args.one("contains"), client: args.one("client"), limit: limit ? Number(limit) : undefined }));
      const lines = r.messages.map((m) => `${m.client} --session ${m.session} --message ${m.message}  ${m.at}\n    ${m.excerpt}`);
      for (const [c, why] of Object.entries(r.unavailable ?? {})) lines.push(`(${c}: unavailable — ${why})`);
      return { json: r, text: lines.join("\n") || "no user messages found" };
    }
    if (args.sub === "check") {
      const r = await ledger.checkEvidence(args.one("client") ?? "", args.one("session") ?? "", args.one("message") ?? "");
      const text = r.status === "found" ? `${r.role}  ${r.at}\n${r.excerpt}` : r.status === "unavailable" ? `unavailable: ${r.reason}` : "not found";
      return { json: r, text };
    }
    throw new UsageError("expected: evidence pick | evidence check");
  }
}

export class StatsCommand extends LedgerCommand {
  readonly name = "stats";
  readonly usage = ["stats"];

  protected async run(ledger: Ledger): Promise<CommandResult> {
    const usage = summarizeUsage(await ledger.usage());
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
}

export class DoctorCommand extends LedgerCommand {
  readonly name = "doctor";
  readonly usage = ["doctor [--fix]"];

  protected async run(ledger: Ledger, args: CliArgs): Promise<CommandResult> {
    const r = await ledger.doctor(args.has("fix"));
    return { json: r, text: r.issues.length ? `${r.issues.join("\n")}${r.fixed ? `\nfixed ${r.fixed}` : ""}` : "ok" };
  }
}
