// stdio MCP server. Depends on ../core only, so it can ship on its own.

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { clientLabel, Ledger, LedgerError, LOG_CLIENTS, MCP_SERVER_NAME, NO_REPO_MESSAGE, VERSION, WORK_STATUSES, type LogEnv } from "../core/index.ts";

export interface ServerOptions {
  /** repository root, or null when the server was not started inside one */
  root: string | null;
  logs?: LogEnv;
}

const INSTRUCTIONS =
  "Work-context ledger stored as Markdown in this repository. At the start of a task call resume_context. " +
  "When an important choice is made or changed, call record_decision or supersede_decision. " +
  "Keep each work's status and next action true with set_work_context; closing a work, update or clear its next action too. " +
  "A result with needs_update names records to fix. " +
  "decided_by 'user' needs evidence of the user's own message (find_evidence); if unsure, use 'agent'.";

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

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

const json = (data: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }] });

function failure(error: unknown): ToolResult {
  if (error instanceof LedgerError) {
    return { isError: true, ...json({ error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) }) };
  }
  return { isError: true, ...json({ error: "internal", message: (error as Error).message }) };
}

export function createServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  const ledger = opts.root ? new Ledger(opts.root, opts.logs ? { logs: opts.logs } : {}) : null;

  // 2026-07-28 clients send their identity in every request's envelope; 2025-era clients once, in initialize
  const clientOf = (ctx: unknown): string => {
    const envelope = (ctx as { mcpReq?: { envelope?: Record<string, { name?: string } | undefined> } } | undefined)?.mcpReq?.envelope;
    return clientLabel(envelope?.["io.modelcontextprotocol/clientInfo"]?.name ?? server.server.getClientVersion()?.name);
  };

  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    readOnly: boolean,
    run: (l: Ledger, args: z.infer<z.ZodObject<S>>, client: string) => Promise<{ data: unknown; count: number }>,
  ) {
    server.registerTool(
      name,
      { description, inputSchema: z.object(shape), annotations: { readOnlyHint: readOnly, openWorldHint: false } },
      (async (args: z.infer<z.ZodObject<S>>, ctx: unknown) => {
        if (!ledger) return { isError: true, ...json({ error: "no_repo", message: NO_REPO_MESSAGE }) };
        const client = clientOf(ctx);
        try {
          const { data, count } = await run(ledger, args, client);
          await ledger.logUsage(name, client, count, true);
          return json(data);
        } catch (error) {
          await ledger.logUsage(name, client, 0, false);
          return failure(error);
        }
      }) as never,
    );
  }

  tool(
    "set_work_context",
    "Create or update a work item: one-line purpose, status, next action, and the goal it serves (parent). Give work_id to create or update that id; omit it to create one with a generated id. A status change needs a reason; old values stay in history.",
    {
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
    },
    false,
    async (l, a, client) => ({ data: await l.setWorkContext(a, client), count: 1 }),
  );

  tool(
    "record_decision",
    "Record a decision on a work item. decided_by 'user' is accepted only with evidence that resolves to the user's message in a session log.",
    { work_id: z.string().max(64), ...decisionFields },
    false,
    async (l, a, client) => ({ data: await l.recordDecision(a, client), count: 1 }),
  );

  tool(
    "supersede_decision",
    "Replace a current decision and record why. The old one stays searchable as superseded.",
    { old_id: z.string().max(64), change_reason: z.string().max(1000), ...decisionFields },
    false,
    async (l, a, client) => ({ data: await l.supersedeDecision(a, client), count: 1 }),
  );

  tool(
    "search_records",
    "Search work items and decisions by words, file path or work id. Current records only unless include_history.",
    {
      query: z.string().max(200).optional(),
      path: z.string().max(300).optional(),
      work_id: z.string().max(64).optional(),
      include_history: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    },
    true,
    async (l, a) => {
      const data = await l.search(a);
      return { data, count: data.items.length };
    },
  );

  tool(
    "resume_context",
    "Purpose, current decisions, recent supersessions and next action of a work item (default: most recently active), as of now. Says so when nothing is recorded; needs_update lists records that are no longer true.",
    { work_id: z.string().max(64).optional() },
    true,
    async (l, a) => {
      const data = await l.resume(a);
      return { data, count: data.found ? 1 : 0 };
    },
  );

  tool(
    "find_evidence",
    "List recent user messages from this project's Claude Code / Codex session logs (the repository, its worktrees and configured session paths; only human_session_paths when set), short and masked, to cite as decision evidence.",
    {
      contains: z.string().max(200).optional(),
      client: z.enum(LOG_CLIENTS as unknown as [string, ...string[]]).optional(),
      limit: z.number().int().min(1).max(20).optional(),
    },
    true,
    async (l, a) => {
      const data = await l.findEvidence(a);
      return { data, count: data.messages.length };
    },
  );

  return server;
}
