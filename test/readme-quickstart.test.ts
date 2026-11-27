// 194 F194-06: the README quick start must work as pasted in a default zsh and in bash.
// Runs the README's own code blocks against the built CLI, in a temporary repository with synthetic logs.

import { execFile, execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { PRODUCT_NAME } from "../src/name.ts";
import { CLAUDE_SESSION, makeWorld, PKG_DIR } from "./helpers.ts";

const exec = promisify(execFile);

function shellPath(name: string): string | null {
  try {
    return execFileSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/** the ```sh blocks of the "Quick start" section, in order */
async function quickStartBlocks(): Promise<string[]> {
  const readme = await readFile(join(PKG_DIR, "README.md"), "utf8");
  const start = readme.indexOf("## Quick start");
  const end = readme.indexOf("\n## ", start + 1);
  const section = readme.slice(start, end);
  return [...section.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1]!);
}

let ledgerDir = "";

beforeAll(async () => {
  // a built package laid out like $LEDGER (dist/cli/main.js); the CLI needs no runtime dependency
  const { base } = await makeWorld({ logs: false });
  ledgerDir = join(base, "ledger");
  await exec(join(PKG_DIR, "node_modules", ".bin", "tsc"), ["-p", join(PKG_DIR, "tsconfig.build.json"), "--outDir", join(ledgerDir, "dist")], { cwd: PKG_DIR });
}, 60_000);

const SHELLS: Array<[string, string[]]> = [
  ["zsh", ["-f", "-e", "-c"]],
  ["bash", ["--noprofile", "--norc", "-e", "-c"]],
];

describe("README quick start", () => {
  for (const [name, flags] of SHELLS) {
    const path = shellPath(name);
    it.skipIf(!path)(`runs as pasted in ${name}`, async () => {
      const blocks = await quickStartBlocks();
      expect(blocks).toHaveLength(2);
      const world = await makeWorld();
      // the second block's placeholders are filled with a user message from the synthetic Claude log
      const script = [blocks[0], blocks[1]!.replace("SESSION_ID", CLAUDE_SESSION).replace("MESSAGE_ID", "u-2"), "ledger resume"].join("\n");
      const { stdout } = await exec(path!, [...flags, script], { cwd: world.root, env: { ...world.env, LEDGER: ledgerDir } });
      expect(stdout).toContain("created: auth (active) Move login to session cookies");
      expect(stdout).toMatch(/recorded: d-\w+ \[agent\] Session cookies instead of JWT/);
      expect(stdout).toMatch(/recorded: d-\w+ \[user·log\] Expire after 30 minutes/);
      expect(stdout).toContain(`[${PRODUCT_NAME}] Work auth (active): Move login to session cookies`);
      expect(stdout).toContain("Next: Write the cookie expiry test");
    });
  }
});
