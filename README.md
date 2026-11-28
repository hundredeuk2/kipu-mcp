# kipu

**Knots of what you and your AI agents decided — tied into a map you can read like `git log --graph`.**

A local work-context ledger for AI coding agents: what you are working on, which decisions are current, and why plans changed.

![The kipu goal map pane: goals as lanes, decisions as knots, what waits for you on top](https://raw.githubusercontent.com/hundredeuk2/kipu-mcp/main/assets/goal-map.png)

*A demo repository's goal map, as the pane beside Claude Code draws it.*

Working with an agent, you accept suggestions fast. A few hours later it is hard to say what you actually decided, which choices were the agent's, and where to go back to. kipu keeps that lineage in your repository and shows it beside your work: where you are, how you got there, and which point to return to.

The name comes from the Inca *khipu* (quipu), a record kept in knotted cords. Here each work item is a string, each decision a knot, and a replaced decision stays on the cord, linked to what replaced it and why.

> **한국어 소개.** AI와 일하다 보면 추천과 결과를 빨리빨리 받아들이느라, 내가 뭘 정했는지, 지금 어디까지 왔는지 놓치기 쉽습니다. kipu는 잉카의 매듭 기록(키푸)처럼 AI 에이전트와의 의사결정 계보를 엮어 둡니다. 이정표가 git graph처럼 같이 보이니, 어디까지 왔고 어디서 되돌리면 되는지 바로 알 수 있습니다.

- **What you are working on** — purpose, status, next action, the goal it serves, and what it waits for you to decide.
- **Which decisions are current** — what replaced what, and why. Superseded decisions stay in the history.
- **Who decided** — `decided_by: user` needs evidence: your own message in this project's Claude Code or Codex session log, or a quote you confirm yourself through the CLI. A user claim without it is refused; the agent's own choices are recorded as `agent` ([how it is checked](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/provenance.md)).

The next session reads it back through `resume_context`, or the session-start hook puts a summary in front of it.

- Session logs are read, never copied: a cited quote is at most 200 characters, with secrets masked.
- Plain Markdown in `<repo>/.kipu/`. No database, no hosted service; commit it to share with your team or ignore it.
- One stdio MCP server for Claude Code, Codex and Claude Desktop, a CLI with the same operations, session-start and Stop hooks, and the map in a pane beside your agent.
- Node 20 or newer. Two runtime dependencies: `@modelcontextprotocol/server`, `zod`.

> Status: early. Not on npm yet; build it from this repository.

## Install

```sh
git clone https://github.com/hundredeuk2/kipu-mcp && cd kipu-mcp
npm install && npm run build
export KIPU="$PWD"
```

Once published (package `@hundredeuk2/kipu-mcp`, bins `kipu` and `kipu-mcp`), `node $KIPU/dist/mcp/main.js` becomes `npx -y @hundredeuk2/kipu-mcp`, and `node $KIPU/dist/cli/main.js …` becomes `npx -y --package @hundredeuk2/kipu-mcp kipu …`.

**Claude Code, as a plugin** (the MCP server and both hooks together):

```sh
claude plugin marketplace add "$KIPU"
# in your project: this project only, or --scope user for every project
claude plugin install kipu@kipu-local --scope local
```

**Claude Code, the MCP server only:** `claude mcp add --transport stdio --scope local kipu -- node $KIPU/dist/mcp/main.js`. To share it through the repository's `.mcp.json` instead, use `claude mcp add --transport stdio --scope project kipu -- node $KIPU/dist/mcp/main.js`; Claude Code then asks each person once to accept the prompt for `kipu` (or approve it in `/mcp`).

**Codex** (in `~/.codex/config.toml`, also in `examples/codex-config.toml`):

```toml
[mcp_servers.kipu]
command = "node"
args = ["/absolute/path/to/kipu-mcp/dist/mcp/main.js"]
default_tools_approval_mode = "approve"   # let kipu's writes through without asking (needed for codex exec)
```

One entry serves every repository: Codex starts the server in the session's folder. `codex mcp add kipu -- node $KIPU/dist/mcp/main.js` writes the first three lines; add the approval line yourself if you use `codex exec`, where a write cannot be approved. Codex hooks are set up separately ([docs/hooks.md](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/hooks.md)).

**Claude Desktop** (`claude_desktop_config.json`; Desktop has no project folder, so name the repository):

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

Worktrees of a repository share the main checkout's `.kipu/` (worktrees of a bare repository keep separate records). `KIPU_ROOT` overrides where the record is. Outside a repository the tools answer `no_repo` and write nothing. Copies of these configs are in `examples/`.

## Quick start (CLI): first work item → first decision → resume

Run inside your repository. The commands work as pasted in both zsh and bash (a test runs this block with `zsh -f` and `bash`):

```sh
kipu() { node "$KIPU/dist/cli/main.js" "$@"; }
kipu work set --id auth --purpose "Move login to session cookies" --next "Write the cookie expiry test"
kipu decide --work auth --choice "Session cookies instead of JWT" --reason "Revocation is simple" --alt "JWT" --ref src/auth.ts --by agent
kipu evidence pick --contains cookie
kipu resume
```

`evidence pick` lists your own messages from this project's session logs (it is fine if it finds none). To record a decision you made, cite one of them with the ids it printed:

```sh
kipu decide --work auth --choice "Expire after 30 minutes" --reason "Security review" --by user \
  --evidence-client claude-code --session SESSION_ID --message MESSAGE_ID
```

An agent does the same through MCP:

```json
{"tool": "set_work_context", "arguments": {"work_id": "auth", "purpose": "Move login to session cookies", "next_action": "Write the cookie expiry test"}}
{"tool": "record_decision", "arguments": {"work_id": "auth", "choice": "Session cookies instead of JWT", "reason": "Revocation is simple", "alternatives": ["JWT"], "refs": ["src/auth.ts"], "decided_by": "agent"}}
{"tool": "resume_context", "arguments": {}}
```

## See the map

The goal map lives in a pane beside the chat: newest record on top, one lane per goal, finished work merged back into its goal, what waits for you on top, and a dashed line where an agent's context was compacted (records above it were written from a summary). It redraws as the records change.

```sh
cd "$KIPU" && npm link        # puts the kipu command on your PATH for the pane
cd /path/to/your/project
claude --plugin-dir "$KIPU/integrations/claude-panel/mod"
```

The pane is a prototype loaded per session; an Orca sidebar panel reads the same map. Details: [docs/goal-map.md](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/goal-map.md).

## Tools (MCP) and commands (CLI)

| MCP tool | CLI | What it does |
|---|---|---|
| `set_work_context` | `work set` | create/update a work item: purpose, status (`active paused blocked done dropped`), next action, `waiting_on_user`, `parent` (the goal it serves), `replaced_by`. A status change needs a reason; old values stay in `history` |
| `record_decision` | `decide` | choice, reason, alternatives, refs (paths/commits), `decided_by`, evidence, `request_key` (a retry creates it once) |
| `supersede_decision` | `supersede` | old decision id + new decision + why it changed; the old one stays, marked `superseded` |
| `search_records` | `search` | words, path, work id; current only unless `include_history` (`--all`) |
| `resume_context` | `resume` | purpose, the goals above it, current decisions, recent supersessions, next action, what waits for you; says "nothing recorded" rather than guessing |
| `find_evidence` | `evidence pick` | your recent messages from this repository's Claude Code / Codex logs (short, masked) to cite |
| — | `evidence check` | look one message up by session and message id |
| — | `graph [--json]` | the goal map as a tree, or as the graph model |
| — | `map` | the map for a panel beside your agent, as one JSON line |
| — | `doctor [--fix]` | malformed files, half-finished supersedes, broken seals, stale locks, unusable settings |
| — | `stats` | how often each tool and hook ran (`.kipu/usage.jsonl`, no content) |
| — | `hook session-start`, `hook stop` | the [hooks](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/hooks.md) |

## AGENTS.md / CLAUDE.md block

Add this to your project's instructions (also in `examples/AGENTS-snippet.md`):

```markdown
## Work-context ledger (kipu)
- At the start of a task, call `resume_context` (or read what the session-start hook printed).
- Keep the work item current with `set_work_context`: purpose, status (with a reason when it changes), next action.
- When an important choice is made, call `record_decision`; when one changes, call `supersede_decision` with the reason.
- Use `decided_by: "user"` only for choices the user stated, with evidence from `find_evidence`. Otherwise use `"agent"`.
- Before changing something a decision covers, check `search_records` (by path or words).
```

## Documentation

- [Hooks and the plugin](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/hooks.md) — the session-start summary, the Stop check on `Kipu-Work:` commits, Codex hooks
- [Who decided](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/provenance.md) — the provenance rule, which session logs are read, `human_session_paths` for multi-agent setups
- [The goal map](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/goal-map.md) — the panels, how to read the map, and the graph model (`graph --json`)
- [Storage](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/storage.md) — the files, retries, several clients at once
- [Architecture](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/architecture.md) and [Contributing](https://github.com/hundredeuk2/kipu-mcp/blob/main/docs/contributing.md)

## License

Apache License 2.0. See [LICENSE](https://github.com/hundredeuk2/kipu-mcp/blob/main/LICENSE).
