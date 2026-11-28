# Hooks and the plugin

## Session-start hook

Prints the resume summary of the in-progress work item (at most ~1,500 characters) when a session starts, or nothing when there is none.

The summary says when it was made (`As of 2026-11-27 19:06 +09:00; later records: resume_context`). An agent session can run for days and keep this text, so it shows how old the picture is. The summary, `resume_context` (`as_of`, `needs_update`), `doctor` and the goal graph (`works[].needs_update`, as a code) also list records that are no longer true, so the agent reading them fixes them with `set_work_context`. `set_work_context` says so too (`needs_update`) when the call that closes a work leaves it in that state. Nothing is changed automatically. There are two rules: a work is done or dropped but its `next_action` was set before the close, and a work is done or dropped but still has `waiting_on_user`. A rule for "commits kept coming but the record did not move" was checked against this repository's history and left out. Work here moves in bursts of minutes, so every threshold tried flagged the normal flow and missed the real case.

**What waits for you comes first.** `set_work_context` takes `waiting_on_user` (CLI `--waiting`): what the work waits for the person to decide or approve, such as "approve merging to main". It is kept apart from the next action, so it does not get buried in it. The summary puts it right after the `As of` line for every open work, not only the summarized one (`Waiting on you: live-view (…) — approve the merge`); `resume_context` returns it as `waiting_on_user`, and the map shows it above the graph and marks the work. Clear it (`""`) once answered.

**The hook never changes ledger records** (`work/`, `decisions/`). It does write one thing: a line in the local, gitignored `.kipu/usage.jsonl` (tool name, time, client, result count — no content), so `stats` can count how often the summary was shown (`hook_session_start`, or `hook_session_compact` right after a compaction). It also notes when the session started, for the Stop hook, in a small file outside the repository (`CLAUDE_PLUGIN_DATA`, or a temp folder). It creates no ledger records when the repository has none; it still notes the session's start outside the repository.

**Claude Code** — `kipu init` adds the session-start hook, and `--with-stop` the Stop hook too ([install.md](install.md#set-the-repository-up-kipu-init)); by hand, `.claude/settings.json` (`examples/claude-code-settings.json`; `kipu` on your PATH from `npm install -g @hundredeuk2/kipu-mcp`, or use `node /absolute/path/to/kipu-mcp/dist/cli/main.js` from a checkout):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "kipu hook session-start" }] }
    ]
  }
}
```

**Stop hook (Claude Code)** — `hook stop` runs when the agent is about to end its turn. It looks at every commit on the current branch made since the session started (by committer date, with no count limit and no early stop at an older-dated ancestor, so a long session's early commits are not cut off) that carries a `Kipu-Work: <id>` trailer. When such a work was not written during the session, does not exist, or was closed with its old next action, the hook sends the agent back once with the list (`{"decision": "block", "reason": …}`). Each commit is brought up at most once per session. The reminder is a few short lines, and the agent may end it with `kipu: no change`, because a reminder that only a write can silence would fill the ledger with filler. The session start comes from the session-start hook, which notes it the first time it sees a session (in `CLAUDE_PLUGIN_DATA`, or a temp folder without the plugin). The transcript is not read, because its format is internal to Claude Code. Without that note the Stop hook stays quiet. It never changes records. It is off by default: `kipu init --with-stop` adds it next to `SessionStart` (by hand: `examples/claude-code-settings.json` has both), and the [plugin](#claude-code-plugin) runs it. It has nothing to check unless commits carry the trailer.

**Codex** — Codex has `SessionStart` and `Stop` hooks with the same input (`cwd`, `session_id`, `stop_hook_active`, …) and output (`hookSpecificOutput.additionalContext`; `{"decision": "block", "reason"}`). Put both in `<repo>/.codex/hooks.json` or `~/.codex/hooks.json` (`examples/codex-hooks.json`), then trust them in `/hooks`: Codex skips hooks it has not been told to trust. If a tool such as Orca manages `~/.codex/hooks.json`, prefer the repository file. Checked with codex-cli 0.172.0: after trusting both hooks, a live `codex exec` turn received the session-start summary. The Stop hook stays silent when there is nothing to flag, so its blocking answer is covered by the tests rather than observed live.

**As a Codex plugin** — Codex reads this folder's `.claude-plugin/marketplace.json` too: `codex plugin marketplace add /absolute/path/to/kipu-mcp`, then `codex plugin add kipu@kipu-local`, installs both hooks (`hooks/hooks.json`; trust them in `/hooks`). Codex installs a copy of the folder (node_modules and dist included): build before adding it, and run `codex plugin add` again after each rebuild. The plugin's MCP server does not start under Codex yet, because Codex does not fill in `${CLAUDE_PLUGIN_ROOT}` for MCP servers: register the server as in [install.md](install.md#codex).

**Claude Desktop chat** has no hooks. The desktop app's Code tab runs Claude Code, with the hooks above.

## Claude Code plugin

This package folder is also a Claude Code plugin (`.claude-plugin/plugin.json`, hooks in `hooks/hooks.json`): the MCP server plus both hooks, installed together. The core stays the MCP server, so Codex and Claude Desktop keep working as in [install.md](install.md). The plugin points at `dist/`, so build first. A local marketplace in the same folder (`.claude-plugin/marketplace.json`) loads the plugin in place:

```sh
npm install && npm run build
claude plugin marketplace add /absolute/path/to/kipu-mcp
claude plugin install kipu@kipu-local --scope local
# or for one session only: claude --plugin-dir /absolute/path/to/kipu-mcp
```

The plugin is read from its folder, not copied: after `npm run build`, the next session start (or `/reload-plugins`) runs the new code.

The plugin's hooks run `hooks/run.mjs`, which hands over to `dist/cli/main.js` and does nothing while the checkout is not built, so enabling the plugin before `npm run build` costs no hook errors. Claude Code remembers a directory marketplace by the absolute path of the checkout that first added it: other clones and worktrees of this repository run that checkout's build.

In your own project you choose: commit `.kipu/` to share the record with your team, or ignore it to keep it local. (How this repository uses its own plugin: [contributing.md](contributing.md#kipu-records-its-own-development).)

If the server is already registered with `claude mcp add`, remove that registration (`claude mcp remove kipu -s local`). Likewise, remove a hand-written SessionStart hook from settings. Otherwise both run, because Claude Code matches plugin servers by command, not by name. Through the plugin, the tools are named `mcp__plugin_kipu_kipu__<tool>`. Each worktree resolves to the main checkout's ledger, so `KIPU_ROOT` is not needed.

After a compaction, the session-start hook runs again (`source: "compact"`), and Claude Code adds its text to the agent's context again: checked in the Claude desktop app's Code tab on 2026-11-28, after a manual `/compact`. Codex documents the same for its `SessionStart` hooks that match `compact`. The `As of` line shows how old a summary is either way.
