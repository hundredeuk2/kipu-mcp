# The goal map

The goal map is shown as terminal text — in your own terminal (`kipu watch`) or in a pane beside your agent — never in a separate window or a web page.

## In a terminal: `kipu watch`

Run `kipu watch` in your project, in a terminal split or tab beside the agent; it comes with the npm package, nothing else to install. It draws the same rows as the pane below, with what waits for you on top, and redraws when a record changes (it looks every 2 seconds, one look at a time; an unchanged record costs one look at the files) or the terminal is resized. It never draws more than the screen holds: what waits for you takes at most a quarter of it, a record at most half, and a graph with more lanes than columns is cut at the edge. Lanes are coloured as in the pane (24-bit colour when `COLORTERM` says so, else an approximation in 256 colours; `--no-color` or `NO_COLOR` for none).

| Key | Does |
|---|---|
| ↑ ↓ (or `k` `j`) | move between rows that open a record (`›`) |
| Enter | open that record in a framed box above the map (the row gets a `▸`); Enter again closes it |
| `x` or Esc | close the record; `n` / `p` page through a long one |
| `f` | show or fold the next-action changes |
| PgUp / PgDn, `g` / `G` | page; first or last row |
| `q` (or Ctrl-C) | quit, leaving the terminal as it was (also when the terminal is closed or the process is sent SIGTERM) |

`kipu watch --once`, or output that is not a terminal (or `TERM=dumb`), prints the map once at the terminal's width (`COLUMNS`) and exits.

## The pane

**Claude Code** — a pane beside the chat (`integrations/claude-panel/mod`, a prototype mod). It opens at session start, redraws every 3 seconds from the session's project, puts what waits for you on top, folds next-action changes (`f`), and pages with `j`/`k`; `/goal-map` opens it again. Move to a row (arrows, or a click) and press Enter to open that record in a framed box above the map (the row gets a `▸`) — a decision's reason, alternatives, who decided with the evidence quote and what replaced what, or a work's state and history, as `kipu show` prints it, taking up to half the pane and paging with `n`/`p`; Enter on the same row again, or `x`, closes it. It runs `kipu` from your PATH (`npm install -g @hundredeuk2/kipu-mcp`, or `npm link` in a checkout), else the build in kipu's own repository. The mod itself is not in the npm package: load it from a checkout. Load it for a session with `claude --plugin-dir /absolute/path/to/kipu-mcp/integrations/claude-panel/mod`, or install it from the checkout's marketplace: `claude plugin marketplace add /absolute/path/to/kipu-mcp`, then `claude plugin install ledger-map@kipu-local --scope local` in your project.

**In the Claude desktop app** — the Code tab draws the same pane once the plugin is installed as above (checked 2026-11-28). The graph is set in the app's monospaced face with no space between rows, so the lanes run on. A click on a row's text opens its record, and another click on it closes it. The coloured graph, time and name stay outside that button, because the app draws a button in its own style.

A project with no records says so instead of drawing an empty pane.

**The question it asks:** `kipu map [--format rows] [--since VERSION]`, run in the project's folder. It prints one JSON line: the map as rows of box-drawing cells, one row per record, with the ledger's `version`. Given the version it already shows, an unchanged ledger answers only `{"status":"unchanged","version":…}` after one look at the record files. Outside a repository it answers `{"status":"no_project"}`. The answer also lists `waiting` (what open works wait for the person, with their lane), and an open work's head row is titled with its next action instead of its purpose. A worktree reads its main checkout's record, so agents in worktrees and branches of one project share one map.

## Reading the map

It reads like a git graph: newest record on top, one row per record with its time and text on the right, one coloured lane per goal. A goal link or top-level mark set in the call that created the work belongs to its creation row; one set later keeps a row of its own.

| mark | meaning |
|---|---|
| `◉` | an active or blocked work's current state (its row shows the next action) |
| `○` | the same, gone quiet: no record for three days (a graph with git activity, `graph --json`, also counts commits on a later day than its last record; the pane skips git to stay fast) |
| `●` | a record: the work created, a state or next-action change, a decision recorded or superseded; also a paused work's current state |
| `○` (on a record) | its link to its goal was written later than the work, or a replacement's transition time was not recorded |
| `■` / `✕` | a finished work (it merges back into its goal one row later) / a dropped one (it stops) |
| `◆` | where the ledger started |
| `│` `├─╯` | a work's line, and where it branches off or merges back into its goal |
| `┆` `┄` | dotted: a stretch before the link was recorded, a replacement being prepared, or a transition with no recorded time |
| `┄┼┄` | a compaction (below) |

A work branches off its goal's lane one row before its first record; a replacement continues the goal's lane from the record where the goal changed, and the old work ends on its own side lane. A lane is reused once its branch has ended. Each work is named once, on its latest row; in the pane, a page that shows a work's line but not its latest row names it on its topmost row there: with `↑` when its latest row is on a newer page, without when folding hides it. Each row stays one line: its text is cut to the pane's width with `…`. Superseded decisions keep their own rows (`Decision superseded`); the old choice stays in the record. Unknown event kinds are left out.

**Compactions** are a dashed mark (`┄┼┄`) at the moment an agent's context was compacted, across the lanes of the works that agent's session wrote to, where those works run at that moment (a lane another work reuses is not marked); other lanes run on. The row also names those works. The row says which client, and why and how much context was left when the client logs it (Codex logs only the time). From that point the session's agent worked from a summary of what came before, so its later records on those lanes are the ones to check. Records on the same lanes can still come from another session: records do not say which session wrote them. A panel redraws when a record changes, so a compaction shows up with the next record written after it.

## The model (`graph --json`)

Where the work was heading, how far it got, and what changed and why. The ledger is the material; `graph --json` turns it into one read-only model that any panel can draw.

**Goal links** on a work item, both optional:
- `parent`: the work id of the goal it serves (`work set --parent ID`). A work without one is top-level, which is how records written before this field read.
- `replaced_by`: the work that took over when this one was dropped (`work set --status dropped --reason … --replaced-by ID`). Only for status `dropped`; to reopen the work, clear it with `--replaced-by ""`.
- `top_level`: say so when a work really has no goal above it (`work set --top-level`, MCP `top_level: true`). Without it, a work with no parent reads as "goal link not recorded", not as a top-level goal. It excludes a parent; setting a parent clears it.
- A link must name a recorded work item other than itself, and following links may never come back to it (no cycles). Changes go to `history` like any other field.
- Links made by hand that point nowhere or form a cycle are cut when read (a cycle at its smallest id), so a screen can always walk up to a top-level goal; `doctor` lists them.

**The model** (`version: 1`, `minor: 1`; fields are only ever added as optional). Version 1.1 puts the gaps and the uncertainty in the data, because a clean picture of missing records is a wrong picture:

```json
{
  "version": 1, "generated_at": "2026-11-26T07:05:00.000+09:00", "root": "my-repo",
  "works": [{ "id": "model", "purpose": "…", "status": "active", "parent": "product", "replaced_by": null,
              "next_action": "…", "created_at": "…", "updated_at": "…" }],
  "decisions": [{ "id": "d-…", "work": "model", "choice": "…", "reason": "…", "decided_by": "user",
                  "provenance": "user·log", "status": "current", "supersedes": null, "superseded_by": null,
                  "alternatives": ["…"],
                  "created_at": "…", "evidence": [{ "client": "claude-code", "session": "…", "message": "…", "quote": "…" }] }],
  "events": [{ "at": "…", "kind": "parent_changed", "work": "model", "ref": null, "from": null, "to": "product",
               "reason": "…", "client": "cli" }]
}
```

**Consumer rule: ignore event kinds you do not know.** New kinds are added under this rule with only a `minor` bump, so a screen written for one version keeps working on the next. Unknown fields are optional and safe to ignore too.

- Works also carry `top_level_confirmed`, `last_event_at` and `parent_linked_late` (the current parent was attached after the work was created, or by hand).
- `last_event_at` and `coverage.last_record_at` come from everything stored (created and updated times, every history entry, every decision), not only from the exported events, so a change with no event kind or an event cut by the size limit still counts.
- `works[].needs_update` (optional): fixed codes for why the record no longer says what is true: `closed_with_old_next` (closed while the next action set before the close was left in) and `closed_still_waiting` (closed while it still waits on the user). Absent when no rule fires, which does not mean the record was checked as true. Added without a `minor` bump under the rule above.
- `works[].waiting_on_user` (optional): what the work waits for the person to decide or approve. Absent when nothing. Added without a `minor` bump under the rule above.
- `decisions[].alternatives`: the options considered, as recorded with the decision (each at most 200 characters, at most 10). Always present; `[]` means none were recorded, not that there were none. Added without a `minor` bump under the rule above.
- `coverage`: `generated_at` and `last_record_at` (a freshly made file can show old records), `ledger_started_at` (the earliest stored time: days before it are "before the ledger", not gaps), `files_read` (record files in the graph), `files_skipped` (`[{path, reason}]`), `entries_skipped` (`[{path, reason, count}]`, always present, `[]` when none), and `truncated` counts.
- Times are never made up. A work or decision whose own time cannot be read (a hand edit such as `created_at: not-a-date`) is left out of the graph and listed in `files_skipped`. A single history entry with an unreadable time is left out of events and freshness and counted in `entries_skipped`; the rest of the file is used. The graph keeps the newest 500 works, 2,000 decisions and 5,000 events; a link into what was left out becomes `null`.
- `activity` (optional): per local date over the last 30 days, `commits`, `commits_linked` (commits with a `Kipu-Work: <id>` or `Decision: <id>` trailer, as git parses trailers) and `ledger_events`. Commits are chosen and counted by their **author date** (closest to the day the work was done), read with `git log --branches --remotes` over the whole history because git can only filter by committer date. It is a stand-in signal for unrecorded work, **not a miss rate**: one goal spans many commits, one commit can serve several, and a dropped goal may have none. Without git, outside a repository or when git fails, `activity` is left out and `coverage.activity_unavailable` says why as a fixed code: `git_not_found`, `not_a_repository`, `unsafe_repository` (git does not trust the folder's owner), `git_timeout`, `git_failed`. git's own message is never copied, since it can hold absolute paths and user names and the graph is meant to be shared. The graph is still made. `graph --no-activity` skips it.
- `compactions` (optional): where a session of this project was compacted (the client replaced the agent's context with a summary) since the ledger started, oldest first, at most 200: `at`, `client`, `works` (the works in this graph that the compacted session wrote to: the lanes the mark crosses), `trigger` (`auto` when the client did it to free context, `manual` for `/compact`, `null` when the log does not say; Codex does not), `tokens_before` and `tokens_after` (Claude Code only, else `null`). Read from Claude Code's `compact_boundary` lines and Codex's `compacted` lines in the sessions that count as this project (a subagent's own compaction is not its session's); with `human_session_paths` set, only the person's own sessions. What counts as a write is read conservatively from the session's log: a ledger tool call whose result came back without an error (Claude Code `tool_use` + `tool_result`; Codex `McpToolCall`, which also records calls a code-mode script made), or a CLI command (`kipu …`, `node …/cli/main.js …`) in a shell command that succeeded, ran inside this repository (following `cd`), and named no other ledger (`--root`, `KIPU_ROOT`). A shell command is read only when it is a plain `&&` chain (where success means every part ran) of nothing but plain `cd <dir>` and CLI calls; anything else (`;`, `||`, pipes, line breaks, heredocs, subshells, comments, `$` expansions outside single quotes, globs, `cd` with an option, `~` or a bare relative name (CDPATH), any other command in the chain) is not read at all. A `--help` call writes nothing, and an id the CLI generated is read from the output only when the chain ran the CLI once. Text that only mentions the CLI, refused calls and writes to another repository do not count; some real writes are missed on purpose rather than risk a mark on the wrong lane. A session that wrote nothing on this map has no mark. Session ids are not included. `graph --no-compactions` skips reading them. Added without a `minor` bump under the rule above.
- Times are in this machine's time zone with its offset, so dates read as your day (the files store UTC).
- `provenance` is worked out again on every read, as in `resume`. Quotes are at most 200 characters, masked.
- `events`, oldest first, one per change: `work_created`, `status_changed`, `next_changed`, `parent_changed`, `purpose_changed`, `replaced_by_changed`, `top_level_changed` (`"true"`/`"false"`) from the work's history, and `decision_recorded`, `decision_superseded` (one per decision; `ref` is its id, `from`/`to` are the old and new choice).
- Reading the map re-checks provenance, so `graph` reads the cited messages in your session logs (nothing from them is printed beyond the label).
- Each `graph` run is counted in `usage.jsonl` as `goal_graph`. Add `--purpose dev` to development and test runs: `stats` leaves them out of the summary and says how many.
- Over MCP there is no map tool: the next agent gets the goals above its work through `resume_context` (`goal_path`) and the session-start hook's `Toward:` line.
