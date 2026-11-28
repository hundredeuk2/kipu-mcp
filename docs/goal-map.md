# The goal map

The goal map is shown in a panel beside your agent, never in a separate window. Each panel asks the ledger the same question and only draws the answer.

## Panels

**Claude Code** — a pane beside the chat (`integrations/claude-panel/mod`, a prototype mod). It opens at session start, redraws every 3 seconds from the session's project, puts what waits for you on top, folds next-action changes (`f`), and pages with `j`/`k`; `/goal-map` opens it again. It runs `kipu` from your PATH (`npm link` in a checkout, or a global install once published), else the build in kipu's own repository. Load it for a session with `claude --plugin-dir /absolute/path/to/kipu-mcp/integrations/claude-panel/mod`. A project with no records says so instead of drawing an empty pane.

**Orca** — a right-sidebar panel (`integrations/orca-panel`, a prototype) showing the map page below.

**The question every panel asks:** `kipu map [--format rows|html] [--since VERSION]`, run in the project's folder. It prints one JSON line: the map as terminal rows (`rows`, the default: box-drawing cells, one row per record, with a line between records of one lane) or as the map page (`html`), with the ledger's `version`. Given the version it already shows, an unchanged ledger answers only `{"status":"unchanged","version":…}` after one look at the record files. Outside a repository it answers `{"status":"no_project"}`. The rows answer also lists `waiting` (what open works wait for the person, with their lane), and an open work's head row is titled with its next action instead of its purpose. A worktree reads its main checkout's record, so agents in worktrees and branches of one project share one map.

## Reading the map

The rows and the map page share one layout (`src/view/layout.ts`). The page (Orca sidebar) adds what a web view can: the dotted curve from a superseded decision to its replacement, hover and details, the **Information** panel. The terminal rows draw the lanes, branches, merges and records, not those. The page takes **graph contract v1 JSON** (below), including the optional v1.1 coverage and activity fields; it does not infer missing parent links. All record text is escaped; the page has no CDN, font downloads or network calls. Light/dark themes follow the device or the Theme selector.

The map reads like a git graph (VS Code's Git Graph): newest record on top, one compact row per record with its text in a column on the right, one coloured lane per goal. A work branches off its goal's lane one row before its first record (from its current goal, dotted while that link was not yet recorded); a finished work merges back into its goal one row after it ends, a dropped one stops, and a replacement continues the goal's lane from the record where the goal changed. A lane is reused once its branch has ended. The work's ID/title label sits on its latest row. A small **Information** button opens the rest. Hover or keyboard-focus a node for its title, kind, readable date and attribution (Owner with evidence status, AI, or recording client); select it to read the full supplied record. Details include choice, reason, alternatives, provenance, the stored quote and session/message IDs. Missing fields, including empty alternatives, are grouped in a closed **Not recorded** section at the end. The original session log is not embedded; quotes remain capped by the producer at 200 characters. Close details or press Escape to return to the graph. On narrow screens details occupy at most 48% of the height.

The graph shows newest records at the top and older records below. Each work is named once beside its latest point; hover or focus its name for counts of superseded decisions, goal transitions and parent changes. A child branches from its current parent at its oldest point below, including a replacement child. Completed work ends in a square and merges back into its goal one row later, and parent paths never extend above their own endpoints. Thin dotted historical segments indicate that creation or parent linkage had not yet been recorded; they do not backdate an event. **Linked here** marks each actual parent change, with From → To in the tooltip. Creation/link nodes identify late linkage and a later-created parent; decision nodes do not inherit these warnings. Labels have space beside each lane; a directional cue appears when there is more horizontal graph content.

Only the current top-level goal path uses a thick trunk; child paths are thinner. Active endpoints are filled circles, completed endpoints squares, and dropped endpoints crosses. Superseded decisions are faded and crossed out, with a purple dotted curve beside the trunk leading to their replacement. Their tooltip names the replacement. If a work transition has no recorded time, only its connector is dotted; the new goal retains its main path.

Name tooltips start with the producer's current parent chain; an unrecorded connection is shown as `(연결 미기록)`. In a narrow panel, wide graphs scroll horizontally using the More cue.

**Information** keeps the current work cards, activity, coverage, theme, filters, branch list and source metadata available without putting them on the initial canvas. Human attribution is distinct from verification of quoted log evidence. Dates and omissions remain explicit in this panel; activity is an author-date proxy, not a missing-decision rate.

A dropped work with a replacement branches at its matching replaced_by_changed event. The replacement continues on the thick left trunk of that goal chain; the old goal ends on a faded side branch. Chains continue through A→B→C, including child goals. Earlier records of an already existing replacement remain visible as a dotted incoming branch. When the transition event is absent, the viewer does not invent a date: it connects after the old goal's last available record with a dotted line and explains this in the summary and Information.

**Compactions** are a dashed mark (`┄┼┄`) at the moment an agent's context was compacted, across the lanes of the works that agent's session wrote to, where those works run at that moment (a lane another work reuses is not marked); other lanes run on. The row also names those works. The row says which client, and why and how much context was left when the client logs it (Codex logs only the time). From that point the session's agent worked from a summary of what came before, so its later records on those lanes are the ones to check. Records on the same lanes can still come from another session: records do not say which session wrote them. A panel redraws when a record changes, so a compaction shows up with the next record written after it.

Days with commits but no ledger events appear as dashed trunk sections only when ledger_started_at is known and the day is not before it. No pre-ledger gaps are drawn. Dashed node borders indicate late parent links or stale active/blocked records; summaries explain the mark. Unknown event kinds are omitted. Unsafe activity error text is reduced to one of five fixed categories. Record strings are inserted literally, never as markup.

## The model (`graph --json`)

Where the work was heading, how far it got, and what changed and why. The ledger is the material; `graph --json` turns it into one read-only model that any panel can draw (the map page, the terminal rows).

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
- `compactions` (optional): where a session of this project was compacted (the client replaced the agent's context with a summary) since the ledger started, oldest first, at most 200: `at`, `client`, `works` (the works in this graph that the compacted session wrote to: the lanes the mark crosses), `trigger` (`auto` when the client did it to free context, `manual` for `/compact`, `null` when the log does not say; Codex does not), `tokens_before` and `tokens_after` (Claude Code only, else `null`). Read from Claude Code's `compact_boundary` lines and Codex's `compacted` lines in the sessions that count as this project (a subagent's own compaction is not its session's); with `human_session_paths` set, only the person's own sessions. What counts as a write is read conservatively from the session's log: a ledger tool call whose result came back without an error (Claude Code `tool_use` + `tool_result`; Codex `McpToolCall`, which also records calls a code-mode script made), or a shell command whose program is the CLI (`kipu …`, `node …/cli/main.js …`) that succeeded, ran inside this repository (following `cd`), and named no other ledger (`--root`, `KIPU_ROOT=`). Text that only mentions the CLI (`echo "kipu work set …"`), refused calls and writes to another repository do not count. A session that wrote nothing on this map has no mark. Session ids are not included. `graph --no-compactions` skips reading them. Added without a `minor` bump under the rule above.
- Times are in this machine's time zone with its offset, so dates read as your day (the files store UTC).
- `provenance` is worked out again on every read, as in `resume`. Quotes are at most 200 characters, masked.
- `events`, oldest first, one per change: `work_created`, `status_changed`, `next_changed`, `parent_changed`, `purpose_changed`, `replaced_by_changed`, `top_level_changed` (`"true"`/`"false"`) from the work's history, and `decision_recorded`, `decision_superseded` (one per decision; `ref` is its id, `from`/`to` are the old and new choice).
- Reading the map re-checks provenance, so `graph` reads the cited messages in your session logs (nothing from them is printed beyond the label).
- Each `graph` run is counted in `usage.jsonl` as `goal_graph`. Add `--purpose dev` to development and test runs: `stats` leaves them out of the summary and says how many.
- Over MCP there is no map tool: the next agent gets the goals above its work through `resume_context` (`goal_path`) and the session-start hook's `Toward:` line.
