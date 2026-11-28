# Storage

## Files

```
.kipu/
  .gitignore            usage.jsonl, tmp/, locks/, config.local.json (local only)
  config.json           optional settings (committed)
  config.local.json     optional personal settings (not committed)
  work/pay.md
  decisions/d-7k2m9xqp.md
  usage.jsonl           tool, time, client, result count, ok — no content
```

A decision:

```markdown
---
id: d-7k2m9xqp
work: pay
status: current
choice: Toss로 간다
decided_by: user
alternatives:
  - Stripe
refs:
  - src/pay/toss.ts
supersedes: ""
superseded_by: ""
evidence:
  - client: claude-code
    session: 11111111-aaaa-4bbb-8ccc-000000000001
    message: u-1
    role: user
    quote: 결제 모듈은 Stripe 말고 Toss로 가자. 키는 [REDACTED] 이거 써
    verified: "true"
    via: log
    text_hash: 3f0c2a9d6b1e4f7a8c5d2e10
    checked_at: "2026-11-26T09:00:03.000Z"
created_at: "2026-11-26T09:00:03.000Z"
client: claude-code
request_key: ""
seal: "v1:9b4f…"
---

## Reason

수수료가 낮다
```

You can edit these files by hand; they are re-read on every call. A file that does not parse is skipped and reported as a warning (`search`, `doctor`). Frontmatter is a small YAML subset: `key: value`, lists, and lists of `key: value` items.

## Retries and response size

`request_key` makes a retried call safe: the same key always maps to the same record id, so it is created once.

Read responses are bounded even when files were edited by hand to any length: each field is cut (with `…`), `resume_context` stays under 6,000 characters and `search_records` under 8,000, dropping trailing items (`more_decisions`, `omitted_for_size`).

## Several clients at once

Each client runs its own server process, all on the same files:
- writes go to a temp file and are renamed into place; new records are created with an exclusive link, so ids never collide;
- updates to one record are serialized with a lock file that names its owner (pid, host, random token). A lock is **never taken from a live owner**, however long it holds it; a waiting call gives up after 30 s with `busy` instead. Only a lock whose owner is a process on this host that no longer exists is reclaimed, and a lock is released only by the holder whose token it carries. A lock from another host (a synced or network folder) is never reclaimed automatically: `doctor` shows it, and you can delete it once no client is running there;
- supersede writes the **new** decision first (the commit point), then marks the old one. If a crash lands in between, readers already treat the old decision as superseded, and a retry with the same `request_key` or `doctor --fix` finishes the second write.

## The usage log

`.kipu/usage.jsonl` holds one line per use: the tool, the time, the client, a result count and whether it worked. It never holds content, and it stays out of git. `kipu stats` sums it up, with the records by provenance (`user·log`, `user·manual`, `agent`, …) and works by status. What it counts:

| tool | when |
|---|---|
| the six MCP tools (`resume_context`, `set_work_context`, …) | an agent calls one |
| `hook_session_start` / `hook_session_compact` | the session-start summary at a new session / right after a compaction |
| `hook_stop` | the Stop check (opt-in) |
| `show_record` | one record opened in full with `kipu show`, or from the pane (it runs `kipu show`) |
| `watch_start` / `watch_open` | `kipu watch` started / a record opened in it with Enter (count it with `show_record` for every opened record) |
| the same names from the CLI (`kipu search` logs `search_records`, `kipu resume` logs `resume_context`), and `goal_graph` | run by hand; `--purpose dev` runs are left out of the summary |

It counts use, not usefulness. Whether a summary saved a re-explanation, or whether a decision went unrecorded, needs a person's note.

