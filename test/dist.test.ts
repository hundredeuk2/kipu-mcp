// The published shape: compiled JS, an MCP-only copy that works without cli/ and hook/,
// and an npm tarball that installs outside the workspace.

import { execFile } from "node:child_process";
import { cp, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { makeWorld, PKG_DIR } from "./helpers.ts";
import { call, connect } from "./mcp-client.ts";

const exec = promisify(execFile);

async function jsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await jsFiles(full)));
    else if (e.name.endsWith(".js")) out.push(full);
  }
  return out;
}

describe("published build", () => {
  let outDir = "";

  it("compiles to JS whose relative imports end in .js", async () => {
    const world = await makeWorld({ logs: false });
    outDir = join(world.base, "dist");
    await exec(join(PKG_DIR, "node_modules", ".bin", "tsc"), ["-p", join(PKG_DIR, "tsconfig.build.json"), "--outDir", outDir], { cwd: PKG_DIR });
    const files = await jsFiles(outDir);
    expect(files.map((f) => f.slice(outDir.length + 1)).sort()).toEqual(
      expect.arrayContaining(["cli/main.js", "core/index.js", "hook/hooks.js", "mcp/main.js", "mcp/server.js", "name.js"]),
    );
    for (const f of files) {
      const text = await readFile(f, "utf8");
      expect(text, f).not.toMatch(/from\s+"\.[^"]*\.ts"/);
    }
  });

  it("an MCP-only copy (core + mcp + name) runs on its own", async () => {
    expect(outDir).not.toBe("");
    const world = await makeWorld();
    const pkg = join(world.base, "mcp-only");
    await mkdir(join(pkg, "dist"), { recursive: true });
    for (const part of ["core", "mcp"]) await cp(join(outDir, part), join(pkg, "dist", part), { recursive: true });
    await cp(join(outDir, "name.js"), join(pkg, "dist", "name.js"));
    await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "mcp-only", type: "module", dependencies: { "@modelcontextprotocol/server": "2.4.0", zod: "4.6.7" } }));
    await symlink(join(PKG_DIR, "node_modules"), join(pkg, "node_modules"), "dir");
    const client = await connect(world, { entry: join(pkg, "dist", "mcp", "main.js"), name: "claude-desktop" });
    expect((await client.listTools()).tools).toHaveLength(6);
    await call(client, "set_work_context", { work_id: "a", purpose: "독립 실행" });
    const r = await call(client, "resume_context", {});
    expect(r.body).toMatchObject({ found: true, work: { id: "a" } });
  });

  it("npm pack --dry-run: dist and README only, no workspace references", async () => {
    const { stdout } = await exec("npm", ["pack", "--dry-run", "--json", "--ignore-scripts=false"], { cwd: PKG_DIR, env: { ...process.env, npm_config_loglevel: "silent" } });
    // npm 10 prints an array, newer npm an object keyed by package name
    const parsed = JSON.parse(stdout.slice(stdout.search(/[[{]/))) as unknown;
    const info = (Array.isArray(parsed) ? parsed[0] : Object.values(parsed as Record<string, unknown>)[0]) as { files: Array<{ path: string }> };
    const paths = info.files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["package.json", "README.md", "dist/mcp/main.js", "dist/cli/main.js", "dist/core/index.d.ts"]));
    expect(paths.filter((p) => p.startsWith("src/") || p.startsWith("test/") || p.endsWith(".ts") && !p.endsWith(".d.ts"))).toEqual([]);
    const manifest = await readFile(join(PKG_DIR, "package.json"), "utf8");
    expect(manifest).not.toMatch(/workspace:/);
    // the build clears dist/ first; the bins must come back executable (npm link and the pane run them directly)
    if (process.platform !== "win32") for (const bin of ["dist/cli/main.js", "dist/mcp/main.js"]) expect((await stat(join(PKG_DIR, bin))).mode & 0o111, bin).not.toBe(0);
  });
});
