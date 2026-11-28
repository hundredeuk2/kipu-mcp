# Install

Every way to connect kipu: the MCP server in Claude Code, Codex and Claude Desktop, the hooks, and the Claude Code plugin from a checkout. The README has the shortest path.

## From npm

The package `@hundredeuk2/kipu-mcp`, bins `kipu` and `kipu-mcp`: `npx -y @hundredeuk2/kipu-mcp` runs the MCP server, and `npx -y --package @hundredeuk2/kipu-mcp kipu …` the CLI. For the hooks and the pane, which run the CLI often, install it once so `kipu` is on your PATH:

```sh
npm install -g @hundredeuk2/kipu-mcp
```

## Claude Code

In your project: `claude mcp add --transport stdio --scope local kipu -- npx -y @hundredeuk2/kipu-mcp`. To share it through the repository's `.mcp.json` instead, use `claude mcp add --transport stdio --scope project kipu -- npx -y @hundredeuk2/kipu-mcp`; Claude Code then asks each person once to accept the prompt for `kipu` (or approve it in `/mcp`).

The session-start summary is a hook: `kipu init` adds it ([below](#set-the-repository-up-kipu-init); by hand: [hooks.md](hooks.md)).

**In the Claude desktop app** — its Code tab runs Claude Code, so the same two steps apply: open a **Local** session on the project folder, and the server, the session-start summary (also after `/compact`) and the opt-in Stop check work as in the terminal (checked 2026-11-28). A cloud session does not reach a server on your machine. The goal map pane runs there too: [goal-map.md](goal-map.md#the-pane).

## Codex

In `~/.codex/config.toml`, also in `examples/codex-config.toml`:

```toml
[mcp_servers.kipu]
command = "npx"
args = ["-y", "@hundredeuk2/kipu-mcp"]
default_tools_approval_mode = "approve"   # let kipu's writes through without asking (needed for codex exec)
```

One entry serves every repository: Codex starts the server in the session's folder. `codex mcp add kipu -- npx -y @hundredeuk2/kipu-mcp` writes the first three lines; add the approval line yourself if you use `codex exec`, where a write cannot be approved. The hooks: `kipu init --client codex` (by hand: [hooks.md](hooks.md)).

**In the ChatGPT desktop app** — Codex there reads the same `~/.codex/config.toml`. After adding the server, quit the app and open it again. Start a Codex task on the project folder, running locally, and trust the project when asked. Approve the kipu hooks in **Review hooks** (in the composer) or **Settings > Hooks**. The server then starts in the project folder, and the session-start summary reaches the agent (checked 2026-11-28). Not checked in the app: the summary after a compaction, and the Stop check. The Codex IDE extension shares the configuration too. Its handling of hooks is not documented, and not checked here.

## Claude Desktop chat

For a project, use the desktop app's Code tab (above). Its plain chat has no project folder, no hooks and no pane. The tools still work there on one repository you name, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "kipu": {
      "command": "npx",
      "args": ["-y", "@hundredeuk2/kipu-mcp"],
      "env": { "KIPU_ROOT": "/absolute/path/to/your/repo" }
    }
  }
}
```

## From this repository

To run your own build, or to use the Claude Code plugin (the MCP server and both hooks in one install, read from the checkout):

```sh
git clone https://github.com/hundredeuk2/kipu-mcp && cd kipu-mcp
npm install && npm run build
export KIPU="$PWD"
```

Then use `node "$KIPU/dist/mcp/main.js"` wherever the commands above say `npx -y @hundredeuk2/kipu-mcp`, and `npm link` puts this build's `kipu` on your PATH. The plugin:

```sh
claude plugin marketplace add "$KIPU"
cd /path/to/your/project
# this project only, or --scope user for every project
claude plugin install kipu@kipu-local --scope local
```

If the server is already registered with `claude mcp add`, remove that registration first ([hooks.md](hooks.md#claude-code-plugin)).

## Which record a session uses

Worktrees of a repository share the main checkout's `.kipu/` (worktrees of a bare repository keep separate records). `KIPU_ROOT` overrides where the record is. Outside a repository the tools answer `no_repo` and write nothing. Copies of these configs are in `examples/`.

## Set the repository up: `kipu init`

Installing the server does not make an agent use it. In your project, `kipu init` (or `npx -y --package @hundredeuk2/kipu-mcp kipu init`) writes what is missing and leaves the rest as it is:

- the instructions block (the README's [Tell your agent](../README.md#tell-your-agent), also `examples/AGENTS-snippet.md`) in `CLAUDE.md`, and with `--client codex` or `all` in `AGENTS.md`;
- Claude Code's session-start hook (with `--with-stop`, the Stop hook too) in `.claude/settings.local.json` (personal: when git does not ignore it already — Claude Code may have written a global ignore for it — init adds it to `.git/info/exclude`, which stays in your clone; one already tracked, or re-included by a `!` rule in a `.gitignore`, is only reported), or with `--shared` in `.claude/settings.json` (committed with the repository). The session-start hook has no matcher, so it also runs after a compaction, and Claude Code adds its summary again ([hooks.md](hooks.md));
- with `--client codex` or `all`, the hooks in `.codex/hooks.json` — trust them in `/hooks`.

Connecting the MCP server stays a separate step (`claude mcp add` / `codex mcp add`, above); init prints the command. To do it by hand instead, add the instructions block to `CLAUDE.md` or `AGENTS.md` and the hooks from [hooks.md](hooks.md).

What it leaves alone, and when it stops:

- Other settings and hooks stay. The file is rewritten as JSON with two-space indentation; a file with comments or broken JSON, or a `hooks` value that is not the documented shape, is reported and nothing is written.
- A hook already there is not added again, in either Claude Code settings file — when it is written in a layout known to run it: `kipu hook <name>` (or a path to `kipu`), `node <checkout>/dist/cli/main.js hook <name>`, `npx -y --package @hundredeuk2/kipu-mcp kipu hook <name>`, or the plugin's `node <…>/hooks/run.mjs <name>`, with nothing after. Any other command is left alone and the hook is added beside it. Session-start hooks must cover both a new session and a compaction: a matcher counts for the sources it matches whole (`startup|compact`, or none).
- When the plugin is enabled where the project runs (user settings, then the project's, then its local ones, as Claude Code reads them; the user settings come from `CLAUDE_CONFIG_DIR` when set), the Claude Code hooks are left to it.
- A link (the file or a folder above it) that leads out of the repository, or to nothing, is refused. In a linked worktree, init sets up that worktree.
- The hooks run `kipu` when it is installed on your PATH, else `npx -y --package @hundredeuk2/kipu-mcp kipu …`, which resolves the package at every session start. After `npm install -g @hundredeuk2/kipu-mcp`, run init again: it switches the hooks it wrote over to `kipu`.

`--dry-run` shows the changes without making them; running init again changes nothing.
