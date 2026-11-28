# Contributing

## Build and test

```sh
npm install && npm run build   # → dist/mcp/main.js (MCP server), dist/cli/main.js (CLI)
npm test                       # vitest
npm run typecheck
```

Running kipu needs Node 20 or newer; running the tests needs Node 22.18 or newer, because some tests start the TypeScript sources directly. The design rules the code keeps are in [architecture.md](architecture.md), and `test/structure.test.ts` checks them.

## kipu records its own development

In this repository kipu runs through its own Claude Code plugin, enabled per person rather than committed: run `npm install && npm run build`, then `claude plugin marketplace add ./` and `claude plugin install kipu@kipu-local --scope local` (this writes the git-ignored `.claude/settings.local.json`). The record is `.kipu/` at the repository root, kept out of git here (`.gitignore`). Details on the plugin are in [hooks.md](hooks.md#claude-code-plugin).

## Renaming

The name `kipu` comes from `PRODUCT_NAME` in `src/name.ts`; the code derives everything else from it (CLI and MCP bin names, MCP server name, the `.kipu` folder, the `KIPU_` environment prefix, the `Kipu-Work` commit trailer). These places cannot import it and must be changed by hand:

| place | what |
|---|---|
| `package.json` | `name`, the two `bin` keys |
| `README.md` and `docs/` | title, commands (`claude mcp add`, `npx`), config snippets, store folder, variable names, AGENTS block heading |
| `README.ko.md` | the same, in the Korean README (not checked by the test) |
| `examples/codex-config.toml`, `examples/claude_desktop_config.json` | server name, root variable |
| `examples/AGENTS-snippet.md` | heading |
| `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` | plugin name, MCP server name, marketplace name (`<name>-local`) |

`test/structure.test.ts` finds the name in each of these positions and compares it with `src/name.ts`, so a leftover old name fails the test.
