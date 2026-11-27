#!/usr/bin/env node
// stdio entry (MCP_BIN_NAME in name.ts). The ledger lives in the repository around the working directory
// (or the folder named by the <ENV_PREFIX>_ROOT variable).

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { resolveRoot } from "../core/index.ts";
import { createServer } from "./server.ts";

const root = resolveRoot(process.cwd());
serveStdio(() => createServer({ root }), { onerror: (error) => process.stderr.write(`${error.message}\n`) });
