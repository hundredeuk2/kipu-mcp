// SDK client helpers for the stdio server tests.
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach } from "vitest";
import { PKG_DIR, type World } from "./helpers.ts";

export const MCP_TOOLS = ["find_evidence", "record_decision", "resume_context", "search_records", "set_work_context", "supersede_decision"];

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

/** Connect an SDK client to a stdio server process (`entry` defaults to the TS source). */
export async function connect(world: Pick<World, "root" | "env">, opts: { name?: string; legacy?: boolean; entry?: string; cwd?: string } = {}) {
  const client = new Client(
    { name: opts.name ?? "claude-code", version: "0.0.0" },
    opts.legacy ? { versionNegotiation: { mode: "legacy" } } : { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [opts.entry ?? join(PKG_DIR, "src", "mcp", "main.ts")], cwd: opts.cwd ?? world.root, env: world.env, stderr: "pipe" }),
  );
  clients.push(client);
  return client;
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const content = r.content as Array<{ type: string; text: string }>;
  const text = content[0]!.text;
  let body: Record<string, any>;
  try {
    body = JSON.parse(text) as Record<string, any>;
  } catch {
    body = { raw: text }; // the SDK's own input-validation message is plain text
  }
  return { isError: r.isError === true, body };
}
