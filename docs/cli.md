# CLI

The CLI does what the MCP tools do, plus the map, evidence lookups, stats and checks. `npm install -g @hundredeuk2/kipu-mcp` gives you `kipu`, or run it once with `npx -y --package @hundredeuk2/kipu-mcp kipu …`. The quick start below runs it from a checkout (`KIPU` is the folder you built, see [install.md](install.md)); with the global install, drop the `kipu()` line.

## Quick start: first work item → first decision → resume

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

## Tools (MCP) and commands (CLI)

| MCP tool | CLI | What it does |
|---|---|---|
| `set_work_context` | `work set` | create/update a work item: purpose, status (`active paused blocked done dropped`), next action, `waiting_on_user`, `parent` (the goal it serves), `replaced_by`. A status change needs a reason; old values stay in `history` |
| `record_decision` | `decide` | choice, reason, alternatives, refs (paths/commits), `decided_by`, evidence, `request_key` (a retry creates it once) |
| `supersede_decision` | `supersede` | old decision id + new decision + why it changed; the old one stays, marked `superseded` |
| `search_records` with `id` (and `kind` when a work and a decision share the id) | `show ID [--kind work\|decision]` | one decision or work in full: a decision's reason, alternatives, files, who decided with the evidence quote, and its chain of replacements; a work's state, decisions in force and newest history |
| `search_records` | `search` | words, path, work id; current only unless `include_history` (`--all`) |
| `resume_context` | `resume` | purpose, the goals above it, current decisions, recent supersessions, next action, what waits for you; says "nothing recorded" rather than guessing |
| `find_evidence` | `evidence pick` | your recent messages from this repository's Claude Code / Codex logs (short, masked) to cite |
| — | `evidence check` | look one message up by session and message id |
| — | `graph [--json]` | the goal map as a tree, or as the graph model |
| — | `watch [--once] [--no-color]` | the goal map on this terminal, kept current; Enter opens a record ([goal-map.md](goal-map.md#in-a-terminal-kipu-watch)) |
| — | `map` | the map for a panel beside your agent, as one JSON line |
| — | `init [--client claude\|codex\|all] [--shared] [--with-stop] [--dry-run]` | set the repository up: the agent instructions and the session-start hook (`--with-stop`: the Stop hook too) ([install.md](install.md#set-the-repository-up-kipu-init)) |
| — | `doctor [--fix]` | malformed files, half-finished supersedes, broken seals, stale locks, unusable settings |
| — | `stats` | how often each tool and hook ran (`.kipu/usage.jsonl`, no content), and the records by provenance and work status ([storage.md](storage.md#the-usage-log)) |
| — | `hook session-start`, `hook stop` | the [hooks](hooks.md) |

