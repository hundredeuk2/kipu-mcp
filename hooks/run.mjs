// Plugin hook entry: run `kipu hook <event>` from this checkout's build, or do nothing when it is not built yet.
// It is committed (dist/ is not), so a fresh clone with the plugin enabled stays quiet instead of failing every turn.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
if (existsSync(cli)) {
  process.argv = [process.argv[0], cli, "hook", ...process.argv.slice(2)];
  await import(new URL("../dist/cli/main.js", import.meta.url).href);
}
