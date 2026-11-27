// Detachability (decision 008, owner 6): the name lives in one place, nothing imports the workspace,
// and the MCP server reaches only core.

import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_NAME, ENV_PREFIX, MCP_BIN_NAME, MCP_SERVER_NAME, PACKAGE_NAME, PRODUCT_NAME, STORE_DIR } from "../src/name.ts";
import { PKG_DIR } from "./helpers.ts";

const SRC = join(PKG_DIR, "src");

async function sources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sources(full)));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

async function importsOf(file: string): Promise<string[]> {
  const text = await readFile(file, "utf8");
  return [...text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1]!);
}

/** files reachable from `entry` through relative imports */
async function closure(entry: string): Promise<Set<string>> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of await importsOf(file)) if (spec.startsWith(".")) stack.push(join(file, "..", spec));
  }
  return seen;
}

describe("package structure", () => {
  it("package.json name and bins follow src/name.ts", async () => {
    const pkg = JSON.parse(await readFile(join(PKG_DIR, "package.json"), "utf8")) as { name: string; bin: Record<string, string>; private: boolean };
    expect(pkg.name).toBe(PACKAGE_NAME);
    expect(Object.keys(pkg.bin).sort()).toEqual([CLI_NAME, MCP_BIN_NAME].sort());
    expect(pkg.private).toBeUndefined(); // published to npm
  });

  it("the product name is written only in src/name.ts", async () => {
    for (const file of await sources(SRC)) {
      if (file.endsWith("name.ts")) continue;
      expect(await readFile(file, "utf8"), relative(PKG_DIR, file)).not.toMatch(/kipu|KIPU/);
    }
  });

  it("imports nothing from the workspace, only the SDK, zod and node builtins", async () => {
    const pkg = JSON.parse(await readFile(join(PKG_DIR, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["@modelcontextprotocol/server", "zod"]);
    expect(JSON.stringify(pkg)).not.toContain("workspace:");
    for (const file of await sources(SRC)) {
      for (const spec of await importsOf(file)) {
        if (spec.startsWith(".")) continue;
        expect(spec, relative(PKG_DIR, file)).toMatch(/^(node:|@modelcontextprotocol\/server(\/stdio)?$|zod$)/);
      }
    }
  });

  it("the MCP server reaches only core and name.ts; core reaches no adapter layer", async () => {
    for (const entry of ["mcp/main.ts", "mcp/server.ts"]) {
      const files = [...(await closure(join(SRC, entry)))].map((f) => relative(SRC, f));
      for (const f of files) expect(f, `${entry} reaches ${f}`).toMatch(/^(mcp\/|core\/|name\.ts$)/);
    }
    const core = [...(await closure(join(SRC, "core", "index.ts")))].map((f) => relative(SRC, f));
    for (const f of core) expect(f).toMatch(/^(core\/|name\.ts$)/);
    const cli = [...(await closure(join(SRC, "cli", "main.ts")))].map((f) => relative(SRC, f));
    expect(cli.some((f) => f.startsWith("mcp/"))).toBe(false);
  });
});

describe("names outside src/name.ts (194 follow-up)", () => {
  // Each pattern marks a position where a name appears; the captured text must equal the constant.
  type Rule = { re: RegExp; expect: (string | undefined)[] };
  const RULES: Record<string, Rule[]> = {
    "README.md": [
      { re: /^# (\S+) \(working name\)/m, expect: [PRODUCT_NAME] },
      { re: /--scope project (\S+) --/g, expect: [MCP_SERVER_NAME] },
      { re: /accept the prompt for `([^`]+)`/g, expect: [MCP_SERVER_NAME] },
      { re: /npx -y (?!--package)([^\s`]+)/g, expect: [PACKAGE_NAME] },
      { re: /npx -y --package (\S+) (\S+) /g, expect: [PACKAGE_NAME, CLI_NAME] },
      { re: /package `([^`]+)`, bins `([^`]+)` and `([^`]+)`/g, expect: [PACKAGE_NAME, CLI_NAME, MCP_BIN_NAME] },
      { re: /\[mcp_servers\.([^\]]+)\]/g, expect: [MCP_SERVER_NAME] },
      { re: /"mcpServers": \{\s*"([^"]+)"/g, expect: [MCP_SERVER_NAME] },
      { re: /\b([A-Z][A-Z0-9_]*)_ROOT\b/g, expect: [ENV_PREFIX] },
      { re: /`<repo>\/(\.[^/\s`]+)\/`/g, expect: [STORE_DIR] },
      { re: /^(\.[^/\s]+)\/$/gm, expect: [STORE_DIR] },
      { re: /`(\.[^/\s`]+)\/usage\.jsonl`/g, expect: [STORE_DIR] },
      { re: /the `(\.[^`]+)` folder/g, expect: [STORE_DIR] },
      { re: /the `([A-Z0-9_]+)_` environment prefix/g, expect: [ENV_PREFIX] },
      { re: /The working name `([^`]+)`/g, expect: [PRODUCT_NAME] },
      { re: /Exported as `([^`]+)\/mcp`/g, expect: [PACKAGE_NAME] },
      { re: /Work-context ledger \(([^)]+)\)/g, expect: [PRODUCT_NAME] },
    ],
    "examples/codex-config.toml": [
      { re: /\[mcp_servers\.([^\]]+)\]/g, expect: [MCP_SERVER_NAME] },
      { re: /\b([A-Z][A-Z0-9_]*)_ROOT\b/g, expect: [ENV_PREFIX] },
    ],
    "examples/claude_desktop_config.json": [
      { re: /"mcpServers": \{\s*"([^"]+)"/g, expect: [MCP_SERVER_NAME] },
      { re: /\b([A-Z][A-Z0-9_]*)_ROOT\b/g, expect: [ENV_PREFIX] },
    ],
    "examples/AGENTS-snippet.md": [{ re: /Work-context ledger \(([^)]+)\)/g, expect: [PRODUCT_NAME] }],
    ".claude-plugin/plugin.json": [
      { re: /^  "name": "([^"]+)"/gm, expect: [PRODUCT_NAME] },
      { re: /"mcpServers": \{\s*"([^"]+)"/g, expect: [MCP_SERVER_NAME] },
    ],
    ".claude-plugin/marketplace.json": [
      { re: /^  "name": "([^"]+)-local"/gm, expect: [PRODUCT_NAME] },
      { re: /"plugins": \[\s*\{\s*"name": "([^"]+)"/g, expect: [PRODUCT_NAME] },
    ],
  };

  for (const [file, rules] of Object.entries(RULES)) {
    it(`${file} uses the names from src/name.ts`, async () => {
      const text = await readFile(join(PKG_DIR, file), "utf8");
      for (const rule of rules) {
        const re = new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : `${rule.re.flags}g`);
        const found = [...text.matchAll(re)];
        expect(found.length, `${file}: no match for ${rule.re}`).toBeGreaterThan(0);
        for (const m of found) expect(m.slice(1), `${file}: ${m[0]}`).toEqual(rule.expect);
      }
    });
  }

  it("the README lists every hand-maintained file that the test checks", async () => {
    const readme = await readFile(join(PKG_DIR, "README.md"), "utf8");
    for (const file of Object.keys(RULES)) expect(readme).toContain(`\`${file}\``);
  });
});
