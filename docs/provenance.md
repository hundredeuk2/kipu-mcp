# Who decided: provenance, session logs and settings

## The provenance rule

When writing:
- `decided_by: agent` — always accepted. Evidence is optional.
- `decided_by: user` — needs at least one evidence item that checks out:
  - a Claude Code or Codex log message **from a session of this project** (see below), found by `session` + `message` ids (from `find_evidence`) or by a `quote` of it, whose role is **user** (not the assistant, a tool result, injected context, or a line the client writes in the user's role: a compaction summary, a background task notification, a peer agent's message, hook feedback), and whose text contains the quote if one was given; or
  - `manual` evidence (`--manual-quote`) entered through the CLI. Over MCP, manual evidence is not accepted: the server cannot tell that a person confirmed it. (An agent that runs the CLI through a shell can still use it; that is outside what the tool can tell apart.)
- Anything else is **refused** with `provenance_unverified` and the reason per evidence item (`not_user`, `quote_mismatch`, `not_found`, `other_project`, `not_human_session`, `unavailable: …`, `manual_needs_cli`). `not_human_session`: the message is from a session outside `human_session_paths` (see [Settings](#settings-which-sessions-count)). Refusing (rather than saving as "unverified user") keeps the record from claiming the user decided something they did not.

When reading, the label is worked out again; the `verified` flags in the file are not trusted on their own:

| label | meaning |
|---|---|
| `user·log` | the record's seal is intact **and** a cited message still checks out now: same project, role user, same text |
| `user·manual` | seal intact; the evidence is a quote a person entered through the CLI (nothing to re-check) |
| `user·unconfirmed` | seal intact, but the cited log can no longer be read (the client pruned the session, the log moved, or its format changed), or the settings file cannot be read |
| `user·unverified` | no seal, a broken seal, or the log contradicts the evidence (wrong role, other project, outside `human_session_paths`, message changed or missing) |
| `agent` | the agent's own decision |

What the seal guarantees, and what it does not:
- At write time the record gets `seal:`, a checksum over its id, work, choice, `decided_by` and evidence; each log evidence item also keeps `text_hash`, a hash of the cited message's masked text. Editing any of those by hand turns the label into `user·unverified` (`doctor` lists it). The reason text is not sealed, so it stays freely editable.
- It is a checksum, not a signature. Someone who recomputes it on purpose can forge it; anyone who can write the files can also write the logs. It protects the meaning of the label against hand edits and mistakes, not against a person with write access who intends to fake it.
- It says the user wrote the cited message. Whether that message really is the decision is for the person reading it to judge.
- Records written before the seal existed read as `user·unverified`.

## Session logs

Read-only adapters; the formats have no official guarantee.

- Claude Code: `$CLAUDE_CONFIG_DIR` or `~/.claude`, `projects/<folder>/<session>.jsonl`; message id = the line's `uuid`.
- Codex: `$CODEX_HOME` or `~/.codex`, `sessions/**/rollout-*.jsonl` and the compressed `rollout-*.jsonl.zst` (read on Node 22.15+, which has zstd); message id = `line:<n>`. What you typed is the `item_completed` UserMessage (older versions: `user_message`); the `thread_history` SQLite file is a copy of the rollouts and is not read.

Which sessions count as this project: those whose **recorded working directory** (Claude: the `cwd` on its lines; Codex: `session_meta.cwd`)
- belongs to the same repository: the repository around it has the same git common dir (read from its `.git`). Plain subfolders and every worktree count; a separate repository below the root (`repo/child`, a submodule) or next to it (`repo-private`) does not, whatever its path looks like; or
- is inside a folder listed in `session_paths` or `human_session_paths` that is **not** part of this repository ([Settings](#settings-which-sessions-count)). Listing a folder there is an intentional addition, so another repository named there counts. Listing a folder of this repository (such as `"."`) adds nothing beyond the first rule.

Paths are compared on path boundaries and both as written and as real paths (macOS `/tmp` is `/private/tmp`). This applies to listing, to lookups by id and to the read-time check alike; evidence from another project is refused. A session whose working directory cannot be read is left out. A folder that no longer exists is judged by its nearest existing parent, so a removed worktree's sessions read as another project.

Claude Code log folders are named after the working directory as the client saw it, possibly through an alias. A folder whose name matches none of the project's known paths is judged by the working directory one of its sessions records (its first lines only).

## Settings: which sessions count

Optional. `.kipu/config.json` (committed, shared with everyone who clones) and `.kipu/config.local.json` (gitignored, yours only) take the same keys; lists from both are combined.

```json
{
  "session_paths": ["~/notes/project-planning"],
  "human_session_paths": ["~/notes/project-planning", "."]
}
```

- `session_paths`: other folders whose sessions count as this project, e.g. a planning folder outside the repository where you talk to an agent about it, or a separate repository inside this one that you want included.
- `human_session_paths`: when set, only user messages from sessions under these folders count as **your** words for `decided_by: user`. Messages from other sessions of the project are refused with `not_human_session`, left out of `find_evidence` (which then answers `human_sessions_only: true`), and decisions already citing them read as `user·unverified`. These folders count as this project too. List the repository itself (`"."`) if you also talk to agents there.
- Paths: `~/…` is your home folder, relative paths are against the repository root, absolute paths as written. The filesystem root and the home folder itself are refused as too broad. Unknown keys are refused (a misspelt key must not silently drop a restriction).
- If a settings file cannot be used (bad JSON, unknown key, wrong type), **no** log message counts as the user's until it is fixed: `find_evidence` and the evidence checks answer `unavailable` with the reason, and `doctor` lists it.

**Multi-agent setups.** When an orchestrator starts agents and pastes their task into the session (Orca, scripted `claude -p`, Codex workers, …), the log records that pasted text with the **user** role. The tool cannot tell it from something you typed, and it does not guess from the wording. Without `human_session_paths`, an agent can cite its own brief as "the user decided". If agents work in sessions you do not type in, set `human_session_paths` to the folders you do.

**Personal paths.** `config.json` is committed. An absolute path such as `/Users/you/...` puts your user name and folder layout in the repository, which matters for a public one. Prefer `~/…` or relative paths there, and put anything personal in `config.local.json`. That file is listed in `.kipu/.gitignore` (stores made before it existed get the line on their next write, or with `doctor --fix`). It is also why there are two files rather than one: a team can commit the rule, and each person keeps their own folders out of history.

When something cannot be read, the answer says so instead of looking empty: `find_evidence` reports `unavailable` per client, for example "1 session file(s) in an unrecognized format" or "… whose project could not be determined", next to whatever could be read. A session with no user messages, or a torn last line of a running session, is normal and not reported.

Nothing from a log is written to the repository except the short, masked quote of the cited message, its ids and a hash of its masked text.
