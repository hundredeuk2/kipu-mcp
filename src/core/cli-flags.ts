// The CLI's flags that take no value. The CLI parses its arguments with them, and reading a CLI command back from a
// session log (logs/ledger-writes.ts) has to consume flag values the same way, so both use this one list.

export const CLI_BOOLEAN_FLAGS: ReadonlySet<string> = new Set(["json", "all", "fix", "help", "top-level", "no-activity", "no-compactions", "shared", "dry-run", "once", "no-color", "with-stop"]);
