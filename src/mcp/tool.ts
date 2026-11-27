// One MCP tool over the ledger: its name, what it tells the model, its input shape, and what it does. The server
// handles the rest the same way for every tool (no repository, usage log, errors as JSON).

import type { z } from "zod";
import type { Ledger } from "../core/index.ts";

export interface ToolOutcome {
  data: unknown;
  /** how many records the answer holds, for the local usage log */
  count: number;
}

export abstract class LedgerTool<S extends z.ZodRawShape = z.ZodRawShape> {
  abstract readonly name: string;
  abstract readonly description: string;
  abstract readonly shape: S;
  /** true for tools that only read */
  abstract readonly readOnly: boolean;
  abstract run(ledger: Ledger, args: z.infer<z.ZodObject<S>>, client: string): Promise<ToolOutcome>;
}

/** A tool of any input shape, as the server holds them (each checks its own input with its shape). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyLedgerTool = LedgerTool<any>;
