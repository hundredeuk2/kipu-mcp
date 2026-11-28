# Changelog

## 0.2.3 — 2026-11-28

A quieter map, and a usage log that can tell a trial apart.

- The map is quieter: a goal link or top-level mark set in the call that created a work no longer gets its own row ("Parent link changed", "Top-level confirmation changed"); a link set later still does. In the terminal map, the pane and `watch` alike; `graph --json` is unchanged.
- The usage log tells more apart, for a trial: the summary after a compaction (`hook_session_compact`), opening one record (`show_record`, from `kipu show` or the pane), and `kipu watch` starts and records opened in it (`watch_start`, `watch_open`). `kipu stats` adds decisions by provenance and works by status. Still no content. [storage.md](docs/storage.md#the-usage-log)
- The README opens with Claude Code and the goal map side by side: a new idea becomes its own lane as you talk, and the opened decision shows the user's call with the quote and what it replaced (`assets/agent-demo.gif`). The `kipu watch` demo moves next to the watch paragraph.

## 0.2.2 — 2026-11-28

Fixes for a first run from npm, found by trying it as a newcomer.

- **`kipu init` run through npx wrote hooks that could not run.** npx puts its temporary copy of `kipu` on PATH, and init took that copy for an installed CLI. The session-start hook then failed with "command not found" in every later session. Init now ignores a package runner's temporary folder (npx, pnpm dlx, bunx), so the hooks start through npx when `kipu` is not installed. Running `kipu init` again repairs a setup already affected: without `kipu` installed, the bare `kipu hook …` commands init wrote (Stop too, if it was there) switch to the npx form.
- **The Stop hook is opt-in: `kipu init --with-stop`.** It checks only commits that carry the `Kipu-Work` trailer. Nothing told the agent to write that trailer, so by default it checked nothing on every turn. Hooks already installed stay as they are.
- The session-start hook notes the session's start even before the repository has a record, so the Stop check (when on) covers a first session's commits.
- README: install the CLI globally first (`npm install -g`, then `claude mcp add … kipu-mcp`, then `kipu init`), the npx form as the alternative, and a first prompt to try with `kipu watch` beside it.

## 0.2.1 — 2026-11-28

- The README opens with a `kipu watch` demo. A marked row (selected or open) keeps its time in line with the other rows, in the terminal map and in the pane.
- Ready for the official MCP Registry as `io.github.hundredeuk2/kipu-mcp` (`server.json`; `mcpName` in `package.json`).
- Docs: setting kipu up in the Claude desktop app's Code tab and in Codex in the ChatGPT desktop app, both checked; the session-start summary is added again after a compaction (checked in Claude Code).
- The local marketplace also lists the goal map pane (`ledger-map`), so it can be installed where `--plugin-dir` is not available.
- The pane in the Claude desktop app: the graph in the app's monospaced face with no space between rows, lane colours and the name chip kept outside the native row button (the row's text is the button).

## 0.2.0 — 2026-11-28

Set a repository up in one command, open what a point on the map was, and keep the map on any terminal.

### Added

- **`kipu init`** — writes what an agent needs to use the record, and only what is missing: the instructions block in `CLAUDE.md` (Codex: `AGENTS.md`), and the session-start hook (it also runs after a compaction) and Stop hook in `.claude/settings.local.json` (`--shared`: `.claude/settings.json`; `--client codex|all`: `.codex/hooks.json`). Other settings and hooks stay. A hook already there is not added again. A file it cannot read safely stops it before anything is written, and so does a link leading out of the repository. It adds the personal settings file to `.git/info/exclude` when git does not ignore it already, and only reports one that is tracked or re-included by a `!` rule. In a linked worktree it sets up that worktree. `--dry-run` shows the changes first. [install.md](docs/install.md#set-the-repository-up-kipu-init)
- **`kipu watch`** — the goal map kept on the terminal it runs in, from the npm package alone. It shows what waits for you on top and redraws when a record changes. Arrows move between rows, Enter opens that record in a framed box, `f` folds next actions, `q` quits. It never draws wider or taller than the screen, and the terminal is restored on quit or on a signal. `--once` prints the map once. [goal-map.md](docs/goal-map.md#in-a-terminal-kipu-watch)
- **Inspect one record**:
  - `kipu show <id> [--kind work|decision]` on the CLI.
  - `search_records` with `id` over MCP.
  - Enter on a row in the Claude Code pane.

  A decision shows its reason, alternatives, files, who decided with the evidence quote, and its replacement chain: up to 10 links on either side, with how many more there are. A work shows its state, the decisions in force and its recent history.
- The agent instructions now ask the agent to record each of several things the user lists as its own work item, so none drops off the map.

### Changed

- The pane marks the open row, frames the record in the lane's colour, closes it on Enter again or `x`, and fits every row to the pane's width.

## 0.1.0 — 2026-11-28

First release: the MCP server (`resume_context`, `set_work_context`, `record_decision`, `supersede_decision`, `search_records`, `find_evidence`), the CLI, the Claude Code and Codex hooks, the Claude Code plugin, and the goal map pane.
