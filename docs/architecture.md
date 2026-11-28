# Architecture

## Design

kipu is written as small objects with one job each, so a new rule, tool, command or screen is a new class rather than an edit to an old one. A new session-log client is a new `SessionLogSource` subclass plus one entry in the closed `LOG_CLIENTS` list. `test/structure.test.ts` holds these lines.

| layer | objects | what varies by subclass or implementation |
|---|---|---|
| domain (`src/core/domain`) | `WorkItem`, `Decision` | — they keep their own rules: a status change needs a reason, a top-level work has no parent, a decision is sealed; callers get copies, never the state |
| storage (`src/core/store`) | `SnapshotReader`, `WorkReader`/`WorkWriter`, `DecisionReader`/`DecisionWriter`, `StoreHousekeeping` → `MarkdownRecordStore` | the backend; `RecordCodec` → `WorkCodec`, `DecisionCodec` per record kind |
| session logs (`src/core/logs`) | `SessionLogSource` → `ClaudeCodeLogs`, `CodexLogs`; `SessionLogs`; `LedgerWrites` (what a session wrote to this ledger, for compaction marks) | the client: the base holds the shared steps (template method), a subclass reads one format |
| freshness (`src/core/freshness.ts`) | `FreshnessRule` → `ClosedWithOldNext`, `ClosedStillWaiting`; `FreshnessPolicy` | the rule: a new "no longer true" case is a new class |
| services (`src/core/services`) | `WorkService`, `DecisionService`, `SearchService`, `ResumeService`, `Doctor`, `GoalGraphBuilder`, `EvidenceFinder`, `SessionReview`, `RecordDetail`; `EvidenceResolver`, `ProvenanceJudge` | — each depends only on the interfaces it uses (`Clock`, `ScopeSource`, `CommitSource`, `WorkCommitSource`, `CompactionSource` → `LogCompactions`, the store's readers and writers) |
| facade (`src/core/ledger.ts`) | `Ledger` | — wires the defaults; `LedgerParts` replaces any collaborator |
| MCP (`src/mcp`) | `LedgerTool` → one class per tool | the tool |
| CLI (`src/cli`) | `Cli`; `CliCommand` → `LedgerCommand` → one class per command | the command; `LedgerCommand` shares repository, usage log, errors and `--json` |
| hooks (`src/hook`) | `AgentHook` → `SessionStartHook`, `StopHook` | the event; the base guarantees a hook never throws |
| map (`src/live`) | `MapReader`; `MapRenderer` → `RowsMapRenderer`; `MapWatch` over a `Terminal` (`ProcessTerminal`) | how the map is drawn, and kept on a terminal by `watch` |

The map's layout and label code (`src/view/layout.ts`, `labels.ts`), the terminal frame (`frame.ts`: `renderFrame` with a `Palette` → `AnsiPalette` or `PlainPalette`) and one record as text (`detail-text.ts`) stay as plain functions over the graph model, so any other way of drawing the map can reuse them.

## Package layout

- `src/core` — domain, storage, session logs, rules, services and the `Ledger` facade. No MCP, no CLI.
- `src/mcp` — the stdio server; imports only `core` (checked by a test). Exported as `@hundredeuk2/kipu-mcp/mcp` with its own bin, so the server can also be shipped alone: copy `dist/core`, `dist/mcp`, `dist/name.js` (a test does exactly this and runs it).
- `src/cli` — the CLI; imports `core` and `hook`.
- `src/hook` — the session-start and Stop hooks, run through the CLI.
- `src/live` — `map.ts`, the one read every panel asks: the map, or "unchanged" by ledger version; `watch.ts`, the map kept on a terminal.
- `integrations` — the prototype Claude Code pane; not part of the published package.
