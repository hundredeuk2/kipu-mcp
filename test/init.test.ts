// `init`: the agent instructions and hooks for a repository, written once, around what is already there.

import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { AGENT_INSTRUCTIONS, HooksStep, ProjectSetup } from "../src/cli/setup.ts";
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
  // the user's Claude Code settings: a folder of the test's own, never the real one
  const config = join(w.base, "claude-config");
  await mkdir(config, { recursive: true });
  // git without the person's global settings: a global ignore (Claude Code writes one) would change what init sees
  const gitIsolation = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: join(w.base, "xdg") };
  const env = { ...w.env, PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: config, ...gitIsolation };
  const run = (args: string[], extra: Record<string, string> = {}) => exec(process.execPath, [CLI, "init", ...args], { cwd: w.root, env: { ...env, ...extra } });
  const read = (rel: string) => readFile(join(w.root, rel), "utf8");
  const write = async (rel: string, text: string) => {
    await mkdir(join(w.root, rel, ".."), { recursive: true });
    await writeFile(join(w.root, rel), text);
  };
  return { ...w, run, read, write, config, bin, env, gitIsolation };
}

describe("init", () => {
  it("writes the instructions and both Claude Code hooks; a second run changes nothing", async () => {
    const w = await world();
    const first = await w.run([]);
    expect(first.stdout).toMatch(/created\s+CLAUDE\.md/);
    expect(await w.read("CLAUDE.md")).toBe(AGENT_INSTRUCTIONS);
    const settings = JSON.parse(await w.read(".claude/settings.local.json"));
    expect(settings.hooks.SessionStart[0].hooks[0].command).toBe(`${CLI_NAME} hook session-start`);
    expect(settings.hooks.Stop).toBeUndefined(); // the Stop hook is opt-in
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
    expect(JSON.parse(await codex.read(".codex/hooks.json")).hooks.SessionStart[0].hooks[0].command).toBe(`${CLI_NAME} hook session-start`);
    await expect(codex.read("CLAUDE.md")).rejects.toThrow();
    expect(out).toContain("trust its hooks in /hooks");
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
    expect(s.hooks.SessionStart[0].hooks[0].command).toBe(`npx -y --package ${PACKAGE_NAME} ${CLI_NAME} hook session-start`);
    expect(out).toContain(`npm install -g ${PACKAGE_NAME}`);
  });

  it("with the plugin enabled, the Claude Code hooks are left to it", async () => {
    const w = await world();
    await mkdir(join(w.root, ".claude"), { recursive: true });
    await writeFile(join(w.root, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { [`${CLI_NAME}@${CLI_NAME}-local`]: true } }));
    const out = (await w.run([])).stdout;
    expect(out).toMatch(/plugin \(.*\) is enabled/);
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

  it("once the CLI is installed, a rerun switches the hooks it wrote through npx over to it", async () => {
    const w = await world();
    await w.run(["--with-stop"], { PATH: "/usr/bin:/bin" });
    const out = (await w.run(["--with-stop"])).stdout;
    expect(out).toMatch(/now run kipu instead of npx/);
    const s = JSON.parse(await w.read(".claude/settings.local.json"));
    expect([s.hooks.SessionStart, s.hooks.Stop].map((l: Array<{ hooks: Array<{ command: string }> }>) => l.map((e) => e.hooks[0]!.command))).toEqual([[`${CLI_NAME} hook session-start`], [`${CLI_NAME} hook stop`]]);
  });

  it("a hook that only mentions the command, or a session start scoped away from compaction, does not count", async () => {
    const w = await world();
    const theirs = { hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: `${CLI_NAME} hook session-start` }] }], Stop: [{ hooks: [{ type: "command", command: `echo "${CLI_NAME} hook stop"` }] }] } };
    await w.write(".claude/settings.local.json", JSON.stringify(theirs));
    await w.run(["--with-stop"]);
    const s = JSON.parse(await w.read(".claude/settings.local.json"));
    expect(s.hooks.SessionStart).toHaveLength(2);
    expect(s.hooks.SessionStart[1]).toEqual({ hooks: [{ type: "command", command: `${CLI_NAME} hook session-start` }] });
    expect(s.hooks.Stop).toHaveLength(2);
    // matched by the layouts that run it, and a matcher that matches startup and compact whole
    const cmd = (command: string, matcher?: string) => ({ matcher, hooks: [{ type: "command", command }] });
    for (const [command, matcher] of [[`/usr/local/bin/${CLI_NAME} hook session-start`, undefined], [`C:\\npm\\${CLI_NAME}.cmd hook session-start`, "*"], [`node /x/dist/cli/main.js hook session-start`, "startup|compact"], [`node "/x/hooks/run.mjs" session-start`, undefined], [`npx --yes --package=${PACKAGE_NAME}@0.2.0 ${CLI_NAME} hook session-start`, ""]] as const) {
      expect(HooksStep.covers([cmd(command, matcher)], "SessionStart", "session-start")).toBe(true);
    }
    // not: help before the subcommand, a node script that is something else, extra words, a matcher that only mentions compact
    for (const command of [`${CLI_NAME} --help hook stop`, `node /tmp/unrelated.mjs ${CLI_NAME} hook stop`, `${CLI_NAME} hook stop --dry-run`, `npx ${PACKAGE_NAME} hook stop`, `npx -p other ${CLI_NAME} hook stop`]) {
      expect(HooksStep.covers([cmd(command)], "Stop", "stop")).toBe(false);
    }
    expect(HooksStep.covers([cmd(`${CLI_NAME} hook session-start`, "^not-compact$")], "SessionStart", "session-start")).toBe(false);
    expect(HooksStep.covers([cmd(`${CLI_NAME} hook session-start`, "compact")], "SessionStart", "session-start")).toBe(false); // startup is left out
    expect(HooksStep.covers([cmd(`${CLI_NAME} hook session-start`, "startup"), cmd(`${CLI_NAME} hook session-start`, "compact")], "SessionStart", "session-start")).toBe(true);
  });

  it("an event or entry that is not the expected shape is refused rather than replaced", async () => {
    for (const bad of [{ Stop: { hooks: [{ type: "command", command: "my-check" }] } }, { Stop: ["my-check"] }, { Stop: [{ hooks: "my-check" }] }]) {
      const w = await world();
      await w.write(".claude/settings.local.json", JSON.stringify({ hooks: bad }));
      await expect(w.run(["--with-stop"])).rejects.toMatchObject({ code: 1 });
      expect(JSON.parse(await w.read(".claude/settings.local.json"))).toEqual({ hooks: bad });
      await expect(w.read("CLAUDE.md")).rejects.toThrow();
    }
  });

  it("a link out of the repository, or to nothing, is refused and nothing is written", async () => {
    const w = await world();
    const outside = join(w.base, "outside.json");
    await writeFile(outside, "{}");
    await mkdir(join(w.root, ".claude"), { recursive: true });
    await symlink(outside, join(w.root, ".claude", "settings.local.json"));
    await expect(w.run([])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("links outside the repository") });
    expect(await readFile(outside, "utf8")).toBe("{}");
    await expect(w.read("CLAUDE.md")).rejects.toThrow();
    const dir = await world(); // a linked folder, and a dangling link
    await mkdir(join(dir.base, "elsewhere"), { recursive: true });
    await symlink(join(dir.base, "elsewhere"), join(dir.root, ".claude"));
    await expect(dir.run([])).rejects.toMatchObject({ code: 1 });
    const dangling = await world();
    await symlink(join(dangling.base, "gone.md"), join(dangling.root, "CLAUDE.md"));
    await expect(dangling.run([])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("link to nothing") });
    const inside = await world(); // a link that stays inside the repository is fine
    await inside.write("docs/agents.md", "# Agents\n");
    await symlink(join(inside.root, "docs", "agents.md"), join(inside.root, "CLAUDE.md"));
    await inside.run([]);
    expect(await inside.read("docs/agents.md")).toContain(AGENT_INSTRUCTIONS);
  });

  it("the plugin counts only when enabled after Claude Code's order: a project's local false overrides the user's true", async () => {
    const w = await world();
    await writeFile(join(w.config, "settings.json"), JSON.stringify({ enabledPlugins: { [`${CLI_NAME}@${CLI_NAME}-local`]: true } }));
    expect((await w.run(["--dry-run"])).stdout).toMatch(/plugin \(.*\) is enabled/); // the user's, through CLAUDE_CONFIG_DIR
    await w.write(".claude/settings.local.json", JSON.stringify({ enabledPlugins: { [`${CLI_NAME}@${CLI_NAME}-local`]: false } }));
    const out = (await w.run([])).stdout;
    expect(out).toMatch(/Claude Code hooks: SessionStart/);
    expect(out).toContain("claude mcp add");
  });

  it("a hook in the other Claude Code settings file counts; --shared after a local init adds no copies", async () => {
    const w = await world();
    await w.run([]);
    expect((await w.run(["--shared"])).stdout).toMatch(/unchanged\s+\.claude\/settings\.json/);
    await expect(w.read(".claude/settings.json")).rejects.toThrow();
  });

  it("in a linked worktree it sets up that worktree, not the main checkout", async () => {
    const w = await world();
    const git = (args: string[], cwd = w.root) => exec("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, env: { ...process.env, ...w.gitIsolation, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    await rm(join(w.root, ".git"), { recursive: true }); // a real repository this time: worktrees need one
    await git(["init", "-q"]);
    await git(["commit", "--allow-empty", "-qm", "init"]);
    const tree = join(w.base, "tree");
    await git(["worktree", "add", "-q", tree]);
    await exec(process.execPath, [CLI, "init"], { cwd: tree, env: w.env });
    expect(await readFile(join(tree, "CLAUDE.md"), "utf8")).toBe(AGENT_INSTRUCTIONS);
    await expect(w.read("CLAUDE.md")).rejects.toThrow();
  });

  it("CRLF instructions stay CRLF", async () => {
    const w = await world();
    await w.write("AGENTS.md", "# Rules\r\nBe kind.\r\n");
    await w.run(["--client", "codex"]);
    const text = await w.read("AGENTS.md");
    expect(text).toBe(`# Rules\r\nBe kind.\r\n\r\n${AGENT_INSTRUCTIONS.replaceAll("\n", "\r\n")}`);
  });

  it("the installed CLI is a runnable file: not a plain one on POSIX; kipu.cmd alone on Windows", async () => {
    const w = await world();
    const plain = join(w.base, "plain");
    await mkdir(plain, { recursive: true });
    await writeFile(join(plain, CLI_NAME), "not runnable");
    expect(ProjectSetup.cliCommand(plain, "darwin")).toMatch(/^npx /);
    expect(ProjectSetup.cliCommand(w.bin, "linux")).toBe(CLI_NAME);
    const win = join(w.base, "win");
    await mkdir(win, { recursive: true });
    await writeFile(join(win, `${CLI_NAME}.cmd`), "@echo off");
    expect(ProjectSetup.cliCommand(`C:\\nowhere;${win}`, "win32")).toBe(CLI_NAME);
    expect(ProjectSetup.cliCommand(win, "darwin")).toMatch(/^npx /);
  });

  it("switching a scoped npx hook over still adds what the scope leaves out", async () => {
    const w = await world();
    await w.write(".claude/settings.local.json", JSON.stringify({ hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: `${HooksStep.NPX} hook session-start` }] }] } }));
    await w.run([]);
    const s = JSON.parse(await w.read(".claude/settings.local.json"));
    expect(s.hooks.SessionStart).toEqual([
      { matcher: "startup", hooks: [{ type: "command", command: `${CLI_NAME} hook session-start` }] },
      { hooks: [{ type: "command", command: `${CLI_NAME} hook session-start` }] },
    ]);
    expect((await w.run([])).stdout).toMatch(/unchanged\s+\.claude/);
  });

  it("a --root that does not exist is reported, not thrown", async () => {
    const w = await world();
    await expect(w.run(["--root", join(w.base, "nowhere")])).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("does not exist") });
  });

  it("keeps the personal settings file out of git through info/exclude, once; a tracked one is only reported", async () => {
    const w = await world();
    const git = (args: string[]) => exec("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: w.root, env: { ...process.env, ...w.gitIsolation, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    await rm(join(w.root, ".git"), { recursive: true });
    await git(["init", "-q"]);
    const out = (await w.run([])).stdout;
    expect(out).toMatch(/kept out of git/);
    expect(await w.read(".git/info/exclude")).toContain("/.claude/settings.local.json\n");
    expect((await git(["status", "--porcelain", "--untracked-files=all"])).stdout).not.toContain("settings.local.json");
    expect((await w.run([])).stdout).toMatch(/already ignored/);
    expect((await w.read(".git/info/exclude")).match(/settings\.local\.json/g)).toHaveLength(1);
    // tracked already: reported, not changed
    const t = await world();
    const tgit = (args: string[]) => exec("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: t.root, env: { ...process.env, ...t.gitIsolation, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    await rm(join(t.root, ".git"), { recursive: true });
    await tgit(["init", "-q"]);
    await t.write(".claude/settings.local.json", "{}");
    await tgit(["add", "-A"]);
    expect((await t.run([])).stdout).toMatch(/tracked by git already/);
    expect(await t.read(".git/info/exclude").catch(() => "")).not.toContain("settings.local.json");
  });

  it("a .gitignore rule that re-includes the settings file is reported and nothing is added; a line already there is not added twice; with the plugin, nothing", async () => {
    const mk = async () => {
      const w = await world();
      const git = (args: string[]) => exec("git", ["-c", "commit.gpgsign=false", ...args], { cwd: w.root, env: { ...process.env, ...w.gitIsolation } });
      await rm(join(w.root, ".git"), { recursive: true });
      await git(["init", "-q"]);
      return w;
    };
    const neg = await mk();
    await neg.write(".gitignore", "!/.claude/settings.local.json\n");
    expect((await neg.run([])).stdout).toMatch(/re-includes it/);
    expect(await neg.read(".git/info/exclude").catch(() => "")).not.toContain("settings.local.json");
    const dup = await mk();
    await dup.write(".git/info/exclude", "/.claude/settings.local.json\n");
    await dup.write(".gitignore", "!/.claude/settings.local.json\n"); // the line is there and still loses
    await dup.run([]);
    expect((await dup.read(".git/info/exclude")).match(/settings\.local\.json/g)).toHaveLength(1);
    const plugin = await mk();
    await writeFile(join(plugin.config, "settings.json"), JSON.stringify({ enabledPlugins: { [`${CLI_NAME}@${CLI_NAME}-local`]: true } }));
    await plugin.run([]);
    expect(await plugin.read(".git/info/exclude").catch(() => "")).not.toContain("settings.local.json");
  });

  it("--with-stop adds the Stop hook; a default rerun leaves it", async () => {
    const w = await world();
    await w.run(["--with-stop"]);
    const s = JSON.parse(await w.read(".claude/settings.local.json"));
    expect(s.hooks.Stop[0].hooks[0].command).toBe(`${CLI_NAME} hook stop`);
    expect((await w.run([])).stdout).toMatch(/unchanged\s+\.claude\/settings\.local\.json/);
  });

  it("a package runner's temporary bin folder on PATH is not an installed CLI (npx, pnpm dlx, bunx)", async () => {
    const w = await world();
    for (const tmp of [join(w.base, ".npm", "_npx", "a1b2", "node_modules", ".bin"), join(w.base, "pnpm", "dlx-x1", "node_modules", ".bin"), join(w.base, "Library", "Caches", "pnpm", "dlx", "a1b2c3", "node_modules", ".bin"), join(w.base, "tmp", "bunx-501-kipu", "node_modules", ".bin")]) {
      await mkdir(tmp, { recursive: true });
      await writeFile(join(tmp, CLI_NAME), "#!/bin/sh\n");
      await chmod(join(tmp, CLI_NAME), 0o755);
      expect(ProjectSetup.cliCommand(tmp, "darwin"), tmp).toMatch(/^npx /);
    }
    // through init, as npx runs it: the hooks name the npx form and the output says how to install
    const npxBin = join(w.base, ".npm", "_npx", "a1b2", "node_modules", ".bin");
    const out = (await w.run([], { PATH: `${npxBin}:/usr/bin:/bin` })).stdout;
    expect(JSON.parse(await w.read(".claude/settings.local.json")).hooks.SessionStart[0].hooks[0].command).toMatch(/^npx -y --package /);
    expect(out).toContain("npm install -g");
  });

  it("upgrading an init made through npx before 0.2.2: without the CLI installed, its bare hooks switch to npx (Stop too, if it was there)", async () => {
    for (const [client, file] of [["claude", ".claude/settings.local.json"], ["codex", ".codex/hooks.json"]] as const) {
      const w = await world();
      const bare = { permissions: { allow: ["Bash(ls)"] }, hooks: { SessionStart: [{ hooks: [{ type: "command", command: `${CLI_NAME} hook session-start` }] }], Stop: [{ hooks: [{ type: "command", command: `${CLI_NAME} hook stop` }] }, { hooks: [{ type: "command", command: "my-check" }] }] } };
      await w.write(file, JSON.stringify(bare));
      const out = (await w.run(["--client", client], { PATH: "/usr/bin:/bin" })).stdout;
      expect(out).toMatch(/SessionStart, Stop now run through npx/);
      const s = JSON.parse(await w.read(file));
      expect(s.hooks.SessionStart[0].hooks[0].command).toBe(`${HooksStep.NPX} hook session-start`);
      expect(s.hooks.Stop.map((e: { hooks: Array<{ command: string }> }) => e.hooks[0]!.command)).toEqual([`${HooksStep.NPX} hook stop`, "my-check"]);
      expect(s.permissions).toEqual(bare.permissions);
      // a rerun changes nothing; a later global install switches them to the installed CLI
      expect((await w.run(["--client", client], { PATH: "/usr/bin:/bin" })).stdout).toMatch(/hooks already there/);
      await w.run(["--client", client]);
      expect(JSON.parse(await w.read(file)).hooks.Stop[0].hooks[0].command).toBe(`${CLI_NAME} hook stop`);
    }
  });
});
