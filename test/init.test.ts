// `init`: the agent instructions and hooks for a repository, written once, around what is already there.

import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { AGENT_INSTRUCTIONS } from "../src/cli/setup.ts";
import { CLI_NAME, PACKAGE_NAME } from "../src/name.ts";
import { makeWorld, PKG_DIR } from "./helpers.ts";

const exec = promisify(execFile);
const CLI = join(PKG_DIR, "src", "cli", "main.ts");

async function world() {
  const w = await makeWorld({ logs: false });
  // a PATH with the CLI on it, so hooks name the installed command
  const bin = join(w.base, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, CLI_NAME), "#!/bin/sh\n");
  await chmod(join(bin, CLI_NAME), 0o755);
  const env = { ...w.env, PATH: `${bin}:${process.env.PATH}` };
  const run = (args: string[], extra: Record<string, string> = {}) => exec(process.execPath, [CLI, "init", ...args], { cwd: w.root, env: { ...env, ...extra } });
  const read = (rel: string) => readFile(join(w.root, rel), "utf8");
  return { ...w, run, read };
}

describe("init", () => {
  it("writes the instructions and both Claude Code hooks; a second run changes nothing", async () => {
    const w = await world();
    const first = await w.run([]);
    expect(first.stdout).toMatch(/created\s+CLAUDE\.md/);
    expect(await w.read("CLAUDE.md")).toBe(AGENT_INSTRUCTIONS);
    const settings = JSON.parse(await w.read(".claude/settings.local.json"));
    expect(settings.hooks.SessionStart[0].hooks[0].command).toBe(`${CLI_NAME} hook session-start`);
    expect(settings.hooks.Stop[0].hooks[0].command).toBe(`${CLI_NAME} hook stop`);
    const before = [await w.read("CLAUDE.md"), await w.read(".claude/settings.local.json")];
    const second = await w.run([]);
    expect(second.stdout).toMatch(/unchanged\s+CLAUDE\.md/);
    expect([await w.read("CLAUDE.md"), await w.read(".claude/settings.local.json")]).toEqual(before);
  });

  it("keeps what is already there: other settings and hooks stay, an existing hook is not added twice, text is appended", async () => {
    const w = await world();
    await writeFile(join(w.root, "CLAUDE.md"), "# Project\nOur rules.");
    await mkdir(join(w.root, ".claude"), { recursive: true });
    const theirs = { permissions: { allow: ["Bash(ls)"] }, hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }], Stop: [{ hooks: [{ type: "command", command: `node /opt/x/${CLI_NAME}-mcp/dist/cli/main.js hook stop` }] }] } };
    await writeFile(join(w.root, ".claude", "settings.local.json"), JSON.stringify(theirs));
    await w.run([]);
    expect(await w.read("CLAUDE.md")).toBe(`# Project\nOur rules.\n\n${AGENT_INSTRUCTIONS}`);
    const s = JSON.parse(await w.read(".claude/settings.local.json"));
    expect(s.permissions).toEqual(theirs.permissions);
    expect(s.hooks.SessionStart.map((e: { hooks: Array<{ command: string }> }) => e.hooks[0]!.command)).toEqual(["echo hi", `${CLI_NAME} hook session-start`]);
    expect(s.hooks.Stop).toHaveLength(1); // its own Stop hook was there already
  });

  it("refuses a settings file it cannot read safely, and writes nothing at all", async () => {
    const w = await world();
    await mkdir(join(w.root, ".claude"), { recursive: true });
    await writeFile(join(w.root, ".claude", "settings.local.json"), "{ not json");
    await expect(w.run([])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("not valid JSON") });
    await expect(w.read("CLAUDE.md")).rejects.toThrow(); // planned first: nothing written
  });

  it("Codex: AGENTS.md and .codex/hooks.json; all: both clients; --shared: the committed settings", async () => {
    const codex = await world();
    const out = (await codex.run(["--client", "codex"])).stdout;
    expect(await codex.read("AGENTS.md")).toBe(AGENT_INSTRUCTIONS);
    expect(JSON.parse(await codex.read(".codex/hooks.json")).hooks.Stop[0].hooks[0].command).toBe(`${CLI_NAME} hook stop`);
    await expect(codex.read("CLAUDE.md")).rejects.toThrow();
    expect(out).toContain("trust the two hooks in /hooks");
    const both = await world();
    await both.run(["--client", "all", "--shared"]);
    for (const f of ["CLAUDE.md", "AGENTS.md", ".claude/settings.json", ".codex/hooks.json"]) await expect(both.read(f)).resolves.toBeTruthy();
    await expect(both.read(".claude/settings.local.json")).rejects.toThrow();
    await expect(both.run(["--client", "cursor"])).rejects.toMatchObject({ code: 2 });
  });

  it("--dry-run says what it would do and writes nothing", async () => {
    const w = await world();
    const out = (await w.run(["--dry-run"])).stdout;
    expect(out).toMatch(/would create\s+CLAUDE\.md/);
    await expect(w.read("CLAUDE.md")).rejects.toThrow();
  });

  it("without the CLI on PATH, the hooks run it through npx and the output says how to install it", async () => {
    const w = await world();
    const out = (await w.run([], { PATH: "/usr/bin:/bin" })).stdout;
    const s = JSON.parse(await w.read(".claude/settings.local.json"));
    expect(s.hooks.Stop[0].hooks[0].command).toBe(`npx -y --package ${PACKAGE_NAME} ${CLI_NAME} hook stop`);
    expect(out).toContain(`npm install -g ${PACKAGE_NAME}`);
  });

  it("with the plugin enabled, the Claude Code hooks are left to it", async () => {
    const w = await world();
    await mkdir(join(w.root, ".claude"), { recursive: true });
    await writeFile(join(w.root, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { [`${CLI_NAME}@${CLI_NAME}-local`]: true } }));
    const out = (await w.run([])).stdout;
    expect(out).toMatch(/plugin is enabled/);
    await expect(w.read(".claude/settings.local.json")).rejects.toThrow();
    expect(await w.read("CLAUDE.md")).toBe(AGENT_INSTRUCTIONS); // the instructions still help
  });

  it("the instructions are the same block as examples/AGENTS-snippet.md", async () => {
    expect(await readFile(join(PKG_DIR, "examples", "AGENTS-snippet.md"), "utf8")).toBe(AGENT_INSTRUCTIONS);
  });

  it("outside a repository it says so", async () => {
    const w = await world();
    await expect(exec(process.execPath, [CLI, "init"], { cwd: w.base, env: w.env })).rejects.toMatchObject({ code: 2 });
  });
});
