# Install

Every way to connect kipu: the MCP server in Claude Code, Codex and Claude Desktop, the hooks, and the Claude Code plugin from a checkout. The README has the shortest path.

## From npm

The package `@hundredeuk2/kipu-mcp`, bins `kipu` and `kipu-mcp`: `npx -y @hundredeuk2/kipu-mcp` runs the MCP server, and `npx -y --package @hundredeuk2/kipu-mcp kipu …` the CLI. For the hooks and the pane, which run the CLI often, install it once so `kipu` is on your PATH:

```sh
npm install -g @hundredeuk2/kipu-mcp
```

## Claude Code

In your project: `claude mcp add --transport stdio --scope local kipu -- npx -y @hundredeuk2/kipu-mcp`. To share it through the repository's `.mcp.json` instead, use `claude mcp add --transport stdio --scope project kipu -- npx -y @hundredeuk2/kipu-mcp`; Claude Code then asks each person once to accept the prompt for `kipu` (or approve it in `/mcp`).

The session-start summary and the Stop check are hooks ([hooks.md](hooks.md)): with `kipu` installed globally, add `examples/claude-code-settings.json` to your project's `.claude/settings.json`.

## Codex

In `~/.codex/config.toml`, also in `examples/codex-config.toml`:

```toml
[mcp_servers.kipu]
command = "npx"
args = ["-y", "@hundredeuk2/kipu-mcp"]
default_tools_approval_mode = "approve"   # let kipu's writes through without asking (needed for codex exec)
```

One entry serves every repository: Codex starts the server in the session's folder. `codex mcp add kipu -- npx -y @hundredeuk2/kipu-mcp` writes the first three lines; add the approval line yourself if you use `codex exec`, where a write cannot be approved. Codex hooks are set up separately ([hooks.md](hooks.md)).

## Claude Desktop

`claude_desktop_config.json`; Desktop has no project folder, so name the repository:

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
- Claude Code's session-start hook (it runs at startup and again after a compaction) and Stop hook in `.claude/settings.local.json` (yours only), or with `--shared` in `.claude/settings.json` (committed with the repository); other settings and hooks in the file stay;
- with `--client codex` or `all`, both hooks in `.codex/hooks.json` — trust them in `/hooks`.

The hooks run `kipu` when it is on your PATH, else `npx -y --package @hundredeuk2/kipu-mcp kipu …` (slower at every session start; `npm install -g @hundredeuk2/kipu-mcp` and run init again). When the plugin is enabled for the project or for you, the Claude Code hooks are left to it. A settings file that is not valid JSON is reported and nothing is written. `--dry-run` shows the changes without making them; running init again changes nothing.
