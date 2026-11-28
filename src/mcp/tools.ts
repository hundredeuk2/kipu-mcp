// The ledger's MCP tools. A new tool is a new LedgerTool subclass added to ledgerTools(); the server needs no change.

import { z } from "zod";
import { LedgerError, LOG_CLIENTS, WORK_STATUSES, type Ledger } from "../core/index.ts";
import { LedgerTool, type AnyLedgerTool, type ToolOutcome } from "./tool.ts";

const evidenceSchema = z
  .array(
    z.object({
      client: z.enum(LOG_CLIENTS as unknown as [string, ...string[]]),
      session: z.string().max(128).optional(),
      message: z.string().max(128).optional(),
      quote: z.string().max(400).optional().describe("words from the user's message"),
    }),
  )
  .max(5)
  .optional()
  .describe("session+message ids from find_evidence, or a quote to look up");

const decisionFields = {
  choice: z.string().max(200).describe("what was chosen, one line"),
  reason: z.string().max(2000),
  alternatives: z.array(z.string().max(200)).max(10).optional().describe("options considered; omit if none recorded"),
  refs: z.array(z.string().max(300)).max(20).optional().describe("file paths or commits"),
  decided_by: z.enum(["user", "agent"]),
  evidence: evidenceSchema,
  request_key: z.string().max(200).optional().describe("retry key; same key never records twice"),
};

const setWorkShape = {
  work_id: z.string().max(64).optional(),
  purpose: z.string().max(300).optional(),
  status: z.enum(WORK_STATUSES as unknown as [string, ...string[]]).optional(),
  next_action: z.string().max(300).optional(),
  waiting_on_user: z.string().max(300).optional().describe("what this work waits for the user to decide or approve, shown first wherever the work is read; \"\" clears it once answered"),
  parent: z.string().max(64).optional().describe("work id of the goal this work serves; \"\" clears it"),
  replaced_by: z.string().max(64).optional().describe("work id that took over; only with status dropped; \"\" clears it"),
  top_level: z.boolean().optional().describe("true only when the user says this work has no goal above it"),
  reason: z.string().max(300).optional().describe("why it changed"),
  request_key: z.string().max(200).optional(),
};

export class SetWorkContextTool extends LedgerTool<typeof setWorkShape> {
  readonly name = "set_work_context";
  readonly description =
    "Create or update a work item: one-line purpose, status, next action, and the goal it serves (parent). Give work_id to create or update that id; omit it to create one with a generated id. A status change needs a reason; old values stay in history.";
  readonly shape = setWorkShape;
  readonly readOnly = false;

  async run(ledger: Ledger, args: z.infer<z.ZodObject<typeof setWorkShape>>, client: string): Promise<ToolOutcome> {
    return { data: await ledger.setWorkContext(args, client), count: 1 };
  }
}

const recordShape = { work_id: z.string().max(64), ...decisionFields };

export class RecordDecisionTool extends LedgerTool<typeof recordShape> {
  readonly name = "record_decision";
  readonly description = "Record a decision on a work item. decided_by 'user' is accepted only with evidence that resolves to the user's message in a session log.";
  readonly shape = recordShape;
  readonly readOnly = false;

  async run(ledger: Ledger, args: z.infer<z.ZodObject<typeof recordShape>>, client: string): Promise<ToolOutcome> {
    return { data: await ledger.recordDecision(args, client), count: 1 };
  }
}

const supersedeShape = { old_id: z.string().max(64), change_reason: z.string().max(1000), ...decisionFields };

export class SupersedeDecisionTool extends LedgerTool<typeof supersedeShape> {
  readonly name = "supersede_decision";
  readonly description = "Replace a current decision and record why. The old one stays searchable as superseded.";
  readonly shape = supersedeShape;
  readonly readOnly = false;

  async run(ledger: Ledger, args: z.infer<z.ZodObject<typeof supersedeShape>>, client: string): Promise<ToolOutcome> {
    return { data: await ledger.supersedeDecision(args, client), count: 1 };
  }
}

const searchShape = {
  id: z.string().max(64).optional().describe("open one decision or work in full by its id; not combined with the search fields"),
  kind: z.enum(["work", "decision"]).optional().describe("only works or only decisions; with id, which one when a work and a decision share it"),
  query: z.string().max(200).optional(),
  path: z.string().max(300).optional(),
  work_id: z.string().max(64).optional(),
  include_history: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
};

export class SearchRecordsTool extends LedgerTool<typeof searchShape> {
  readonly name = "search_records";
  readonly description =
    "Search work items and decisions by words, file path or work id; current records only unless include_history. Give id (a decision or work id from a result, the map or resume) to get that one record in full: a decision's reason, alternatives, files, who decided with the evidence quote, and its chain of replacements; a work's state and history.";
  readonly shape = searchShape;
  readonly readOnly = true;

  async run(ledger: Ledger, args: z.infer<z.ZodObject<typeof searchShape>>): Promise<ToolOutcome> {
    if (args.id !== undefined) {
      const mixed = (["query", "path", "work_id", "include_history", "limit"] as const).filter((k) => args[k] !== undefined);
      if (mixed.length) LedgerError.invalid(`id opens one record; leave out ${mixed.join(", ")} (or search without id)`);
      const record = await ledger.show(args.id, args.kind);
      return { data: record ? { found: true, record } : { found: false, message: `no decision or work ${args.id}` }, count: record ? 1 : 0 };
    }
    const { id: _id, ...search } = args;
    const data = await ledger.search(search);
    return { data, count: data.items.length };
  }
}

const resumeShape = { work_id: z.string().max(64).optional() };

export class ResumeContextTool extends LedgerTool<typeof resumeShape> {
  readonly name = "resume_context";
  readonly description =
    "Purpose, current decisions, recent supersessions and next action of a work item (default: most recently active), as of now. Says so when nothing is recorded; needs_update lists records that are no longer true.";
  readonly shape = resumeShape;
  readonly readOnly = true;

  async run(ledger: Ledger, args: z.infer<z.ZodObject<typeof resumeShape>>): Promise<ToolOutcome> {
    const data = await ledger.resume(args);
    return { data, count: data.found ? 1 : 0 };
  }
}

const findEvidenceShape = {
  contains: z.string().max(200).optional(),
  client: z.enum(LOG_CLIENTS as unknown as [string, ...string[]]).optional(),
  limit: z.number().int().min(1).max(20).optional(),
};

export class FindEvidenceTool extends LedgerTool<typeof findEvidenceShape> {
  readonly name = "find_evidence";
  readonly description =
    "List recent user messages from this project's Claude Code / Codex session logs (the repository, its worktrees and configured session paths; only human_session_paths when set), short and masked, to cite as decision evidence.";
  readonly shape = findEvidenceShape;
  readonly readOnly = true;

  async run(ledger: Ledger, args: z.infer<z.ZodObject<typeof findEvidenceShape>>): Promise<ToolOutcome> {
    const data = await ledger.findEvidence(args);
    return { data, count: data.messages.length };
  }
}

export function ledgerTools(): AnyLedgerTool[] {
  return [new SetWorkContextTool(), new RecordDecisionTool(), new SupersedeDecisionTool(), new SearchRecordsTool(), new ResumeContextTool(), new FindEvidenceTool()];
}
