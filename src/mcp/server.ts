// stdio MCP server: serves each LedgerTool the same way. Depends on ../core only, so it can ship on its own.

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { clientLabel, Ledger, LedgerError, MCP_SERVER_NAME, NO_REPO_MESSAGE, VERSION, type LogEnv } from "../core/index.ts";
import type { AnyLedgerTool } from "./tool.ts";
import { ledgerTools } from "./tools.ts";

export interface ServerOptions {
  /** repository root, or null when the server was not started inside one */
  root: string | null;
  logs?: LogEnv;
  /** the tools to serve (default: ledgerTools()) */
  tools?: AnyLedgerTool[];
}

const INSTRUCTIONS =
  "Work-context ledger stored as Markdown in this repository. At the start of a task call resume_context. " +
  "When an important choice is made or changed, call record_decision or supersede_decision. " +
  "Keep each work's status and next action true with set_work_context; closing a work, update or clear its next action too. " +
  "A result with needs_update names records to fix. " +
  "decided_by 'user' needs evidence of the user's own message (find_evidence); if unsure, use 'agent'.";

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

  for (const tool of opts.tools ?? ledgerTools()) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: z.object(tool.shape), annotations: { readOnlyHint: tool.readOnly, openWorldHint: false } },
      (async (args: Record<string, unknown>, ctx: unknown) => {
        if (!ledger) return { isError: true, ...json({ error: "no_repo", message: NO_REPO_MESSAGE }) };
        const client = clientOf(ctx);
        try {
          const { data, count } = await tool.run(ledger, args, client);
          await ledger.logUsage(tool.name, client, count, true);
          return json(data);
        } catch (error) {
          await ledger.logUsage(tool.name, client, 0, false);
          return failure(error);
        }
      }) as never,
    );
  }

  return server;
}
