# Install

Every way to connect kipu: the Claude Code plugin (the MCP server plus the session-start and Stop hooks), the MCP server alone, Codex and Claude Desktop. The README has the shortest path.

## From this repository

```sh
git clone https://github.com/hundredeuk2/kipu-mcp && cd kipu-mcp
npm install && npm run build
export KIPU="$PWD"
```

Once published (package `@hundredeuk2/kipu-mcp`, bins `kipu` and `kipu-mcp`), `node "$KIPU/dist/mcp/main.js"` becomes `npx -y @hundredeuk2/kipu-mcp`, and `node $KIPU/dist/cli/main.js …` becomes `npx -y --package @hundredeuk2/kipu-mcp kipu …`.

## Claude Code, as a plugin

The MCP server and both hooks together ([hooks.md](hooks.md)):

```sh
claude plugin marketplace add "$KIPU"
cd /path/to/your/project
# this project only, or --scope user for every project
claude plugin install kipu@kipu-local --scope local
```

## Claude Code, the MCP server only

`claude mcp add --transport stdio --scope local kipu -- node "$KIPU/dist/mcp/main.js"`. To share it through the repository's `.mcp.json` instead, use `claude mcp add --transport stdio --scope project kipu -- node "$KIPU/dist/mcp/main.js"`; Claude Code then asks each person once to accept the prompt for `kipu` (or approve it in `/mcp`).

## Codex

In `~/.codex/config.toml`, also in `examples/codex-config.toml`:

```toml
[mcp_servers.kipu]
command = "node"
args = ["/absolute/path/to/kipu-mcp/dist/mcp/main.js"]
default_tools_approval_mode = "approve"   # let kipu's writes through without asking (needed for codex exec)
```

One entry serves every repository: Codex starts the server in the session's folder. `codex mcp add kipu -- node "$KIPU/dist/mcp/main.js"` writes the first three lines; add the approval line yourself if you use `codex exec`, where a write cannot be approved. Codex hooks are set up separately ([hooks.md](hooks.md)).

## Claude Desktop

`claude_desktop_config.json`; Desktop has no project folder, so name the repository:

```json
{
  "mcpServers": {
    "kipu": {
      "command": "node",
      "args": ["/absolute/path/to/kipu-mcp/dist/mcp/main.js"],
      "env": { "KIPU_ROOT": "/absolute/path/to/your/repo" }
    }
  }
}
```

## Which record a session uses

Worktrees of a repository share the main checkout's `.kipu/` (worktrees of a bare repository keep separate records). `KIPU_ROOT` overrides where the record is. Outside a repository the tools answer `no_repo` and write nothing. Copies of these configs are in `examples/`.

## Then tell your agent

Installing the server does not make an agent use it. Add the instructions block from the [README](../README.md#tell-your-agent) (also `examples/AGENTS-snippet.md`) to your project's `CLAUDE.md` or `AGENTS.md`.
