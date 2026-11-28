// Structure: the name lives in one place, nothing outside the SDK and zod is imported, the MCP server reaches
// only core, and the object design holds (services depend on store interfaces, every tool, command, hook, rule
// and log source extends its abstract base).

import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_NAME, ENV_PREFIX, MCP_BIN_NAME, MCP_SERVER_NAME, PACKAGE_NAME, PRODUCT_NAME, REGISTRY_NAME, STORE_DIR, VERSION, WORK_TRAILER } from "../src/name.ts";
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

  it("one version everywhere: package.json, its lockfile, src/name.ts and the plugin manifest", async () => {
    const json = async (file: string) => JSON.parse(await readFile(join(PKG_DIR, file), "utf8")) as { version: string; packages?: Record<string, { version?: string }> };
    const lock = await json("package-lock.json");
    expect((await json("package.json")).version).toBe(VERSION);
    expect(lock.version).toBe(VERSION);
    expect(lock.packages?.[""]?.version).toBe(VERSION);
    expect((await json(".claude-plugin/plugin.json")).version).toBe(VERSION);
    expect((await json("integrations/claude-panel/mod/.claude-plugin/plugin.json")).version).toBe(VERSION);
  });

  it("the MCP Registry entry (server.json) matches package.json and src/name.ts", async () => {
    const json = async (file: string) => JSON.parse(await readFile(join(PKG_DIR, file), "utf8")) as Record<string, any>;
    const pkg = await json("package.json");
    const server = await json("server.json");
    expect(pkg.mcpName).toBe(REGISTRY_NAME);
    expect(server.name).toBe(REGISTRY_NAME);
    expect(server.title).toBe(PRODUCT_NAME);
    expect(server.version).toBe(VERSION);
    expect(server.packages).toEqual([{ registryType: "npm", identifier: PACKAGE_NAME, version: VERSION, transport: { type: "stdio" } }]);
    expect(server.description.length).toBeLessThanOrEqual(100); // the registry refuses longer
  });

  it("the product name is written only in src/name.ts", async () => {
    for (const file of await sources(SRC)) {
      if (file.endsWith("name.ts")) continue;
      expect(await readFile(file, "utf8"), relative(PKG_DIR, file)).not.toMatch(new RegExp(PRODUCT_NAME, "i"));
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

describe("names outside src/name.ts", () => {
  // the README and docs/ are one text: a name may move between them
  const DOCS = "README.md and docs/";
  const textOf = async (file: string): Promise<string> => {
    if (file !== DOCS) return readFile(join(PKG_DIR, file), "utf8");
    const docs = (await readdir(join(PKG_DIR, "docs"))).filter((f) => f.endsWith(".md")).sort();
    return (await Promise.all(["README.md", ...docs.map((f) => join("docs", f))].map((f) => readFile(join(PKG_DIR, f), "utf8")))).join("\n");
  };
  // Each pattern marks a position where a name appears; the captured text must equal the constant.
  type Rule = { re: RegExp; expect: (string | undefined)[] };
  const RULES: Record<string, Rule[]> = {
    [DOCS]: [
      { re: /^# (\S+)\n/, expect: [PRODUCT_NAME] }, // the README title: the start of the joined text
      { re: /--scope project (\S+) --/g, expect: [MCP_SERVER_NAME] },
      { re: /accept the prompt for `([^`]+)`/g, expect: [MCP_SERVER_NAME] },
      { re: /npx -y (?!--package)([^\s`]+)/g, expect: [PACKAGE_NAME] },
      { re: /npx -y --package (\S+) (\S+) /g, expect: [PACKAGE_NAME, CLI_NAME] },
      { re: /package `([^`]+)`, bins `([^`]+)` and `([^`]+)`/g, expect: [PACKAGE_NAME, CLI_NAME, MCP_BIN_NAME] },
      { re: /\[mcp_servers\.([^\]]+)\]/g, expect: [MCP_SERVER_NAME] },
      { re: /"mcpServers": \{\s*"([^"]+)"/g, expect: [MCP_SERVER_NAME] },
      { re: /\b(?!CLAUDE_PLUGIN_ROOT\b)([A-Z][A-Z0-9_]*)_ROOT\b/g, expect: [ENV_PREFIX] }, // the host's own plugin variable is not ours
      { re: /`<repo>\/(\.[^/\s`]+)\/`/g, expect: [STORE_DIR] },
      { re: /^(\.[^/\s]+)\/$/gm, expect: [STORE_DIR] },
      { re: /`(\.[^/\s`]+)\/usage\.jsonl`/g, expect: [STORE_DIR] },
      { re: /the `(\.[^`]+)` folder/g, expect: [STORE_DIR] },
      { re: /the `([A-Z0-9_]+)_` environment prefix/g, expect: [ENV_PREFIX] },
      { re: /The name `([^`]+)` comes from/g, expect: [PRODUCT_NAME] },
      { re: /Exported as `([^`]+)\/mcp`/g, expect: [PACKAGE_NAME] },
      { re: /Work-context ledger \(([^)]+)\)/g, expect: [PRODUCT_NAME] },
      { re: /`([A-Za-z0-9]+-Work)\b/g, expect: [WORK_TRAILER] },
      { re: /`(\S+): no change`/g, expect: [PRODUCT_NAME] },
      { re: /(?<![a-z0-9-])(?!ledger-map@)([a-z0-9-]+)@([a-z0-9-]+)-local\b/g, expect: [PRODUCT_NAME, PRODUCT_NAME] },
      // the goal map pane is a second plugin of the same marketplace, under its mod's own name
      { re: /\bledger-map@([a-z0-9-]+)-local\b/g, expect: [PRODUCT_NAME] },
      { re: /--scope local (\S+) --/g, expect: [MCP_SERVER_NAME] },
      { re: /codex mcp add (\S+) --/g, expect: [MCP_SERVER_NAME] },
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
      const text = await textOf(file);
      for (const rule of rules) {
        const re = new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : `${rule.re.flags}g`);
        const found = [...text.matchAll(re)];
        expect(found.length, `${file}: no match for ${rule.re}`).toBeGreaterThan(0);
        for (const m of found) expect(m.slice(1), `${file}: ${m[0]}`).toEqual(rule.expect);
      }
    });
  }

  it("the docs list every hand-maintained file that the test checks", async () => {
    const docs = await textOf(DOCS);
    for (const file of Object.keys(RULES)) expect(docs).toContain(file === DOCS ? "`README.md` and `docs/`" : `\`${file}\``);
  });
});

describe("object design", () => {
  it("services and provenance depend on the store's interfaces, never on the Markdown implementation", async () => {
    const files = [...(await sources(join(SRC, "core", "services"))), join(SRC, "core", "provenance.ts")];
    for (const file of files) {
      const specs = await importsOf(file);
      expect(specs.filter((s) => s.includes("markdown-store")), relative(PKG_DIR, file)).toEqual([]);
      for (const s of specs.filter((s) => s.includes("record-store"))) {
        expect(await readFile(file, "utf8"), relative(PKG_DIR, file)).toMatch(new RegExp(`import type [^;]*"${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
      }
    }
  });

  it("plugin hooks (hooks/hooks.json) run the two hooks through the committed entry, for Claude Code and Codex", async () => {
    const file = JSON.parse(await readFile(join(PKG_DIR, "hooks", "hooks.json"), "utf8")) as { hooks: Record<string, Array<{ hooks: Array<{ type: string; command: string }> }>> };
    const commands = Object.fromEntries(Object.entries(file.hooks).map(([event, groups]) => [event, groups.flatMap((g) => g.hooks.map((h) => h.command))]));
    expect(commands).toEqual({
      SessionStart: ['node "${CLAUDE_PLUGIN_ROOT}/hooks/run.mjs" session-start'],
      Stop: ['node "${CLAUDE_PLUGIN_ROOT}/hooks/run.mjs" stop'],
    });
    const plugin = JSON.parse(await readFile(join(PKG_DIR, ".claude-plugin", "plugin.json"), "utf8")) as Record<string, unknown>;
    expect(plugin).not.toHaveProperty("hooks"); // one place for hooks
  });

  it("Ledger only wires collaborators and passes calls on", async () => {
    const text = await readFile(join(SRC, "core", "ledger.ts"), "utf8");
    expect(text.split("\n").length).toBeLessThan(200);
    expect(text).not.toMatch(/node:fs/);
  });

  it("every MCP tool, CLI command, hook, freshness rule and log source extends its abstract base", async () => {
    const { ledgerTools } = await import("../src/mcp/tools.ts");
    const { LedgerTool } = await import("../src/mcp/tool.ts");
    for (const t of ledgerTools()) expect(t).toBeInstanceOf(LedgerTool);
    expect(ledgerTools().map((t) => t.name).sort()).toEqual(["find_evidence", "record_decision", "resume_context", "search_records", "set_work_context", "supersede_decision"]);

    const commands = await import("../src/cli/commands/ledger-commands.ts");
    const hosts = await import("../src/cli/commands/host-commands.ts");
    const { CliCommand, LedgerCommand } = await import("../src/cli/command.ts");
    for (const C of Object.values(commands)) expect(new (C as new () => unknown)()).toBeInstanceOf(LedgerCommand);
    expect(new hosts.MapCommand()).toBeInstanceOf(CliCommand);

    const { AgentHook, SessionStartHook, StopHook } = await import("../src/hook/hooks.ts");
    for (const h of [new SessionStartHook(), new StopHook()]) expect(h).toBeInstanceOf(AgentHook);

    const { FreshnessRule, ClosedWithOldNext, ClosedStillWaiting } = await import("../src/core/freshness.ts");
    for (const r of [new ClosedWithOldNext(), new ClosedStillWaiting()]) expect(r).toBeInstanceOf(FreshnessRule);

    const { SessionLogs } = await import("../src/core/logs/session-logs.ts");
    const { SessionLogSource } = await import("../src/core/logs/session-log.ts");
    const logs = SessionLogs.fromEnv({ claudeDir: "/nonexistent", codexDir: "/nonexistent" });
    for (const c of logs.clients) expect(logs.source(c)).toBeInstanceOf(SessionLogSource);
  });

  it("domain objects do not hand out their state", async () => {
    const { WorkItem } = await import("../src/core/domain/work-item.ts");
    const item = WorkItem.create("w", { purpose: "p" }, { at: "2026-01-01T00:00:00.000Z", client: "t", reason: "" });
    const copy = item.toRecord();
    copy.purpose = "changed";
    copy.history.push({ at: "", client: "", field: "x", from: "", to: "", reason: "" });
    expect(item.toRecord()).toMatchObject({ purpose: "p", history: [expect.objectContaining({ field: "created" })] });
    expect(item.toRecord().history).toHaveLength(1);
    expect(() => item.update({ status: "done" }, { at: "2026-01-02T00:00:00.000Z", client: "t", reason: "" })).toThrow(/needs a reason/);

    // what a caller passes in is copied too: changing it afterwards changes nothing inside
    const input = item.toRecord();
    const held = WorkItem.from(input);
    input.status = "done";
    input.history.push({ at: "", client: "", field: "x", from: "", to: "", reason: "" });
    expect(held.status).toBe("active");
    expect(held.toRecord().history).toHaveLength(1);

    const { Decision } = await import("../src/core/domain/decision.ts");
    const evidence = [{ client: "manual", session: "", message: "", role: "", quote: "q", verified: true, checked_at: "", via: "cli", text_hash: "" }];
    const alternatives = ["b"];
    const d = Decision.create({ id: "d", work: "w", choice: "a", decided_by: "user", alternatives, refs: [], supersedes: "", evidence, created_at: "", client: "t", request_key: "", reason: "r", change_reason: "" });
    evidence[0]!.verified = false;
    alternatives.push("c");
    expect(d.sealIntact).toBe(true);
    expect(d.toRecord()).toMatchObject({ alternatives: ["b"], evidence: [expect.objectContaining({ verified: true })] });
    const raw = d.toRecord();
    const fromRaw = Decision.from(raw);
    raw.choice = "changed";
    expect(fromRaw.toRecord().choice).toBe("a");
  });
});
