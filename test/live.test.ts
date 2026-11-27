import { execFile } from "node:child_process";
import { request } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { Ledger } from "../src/core/ledger.ts";
import { openLive } from "../src/live/open.ts";
import { type LiveServer, startLiveServer } from "../src/live/server.ts";
import { makeWorld, PKG_DIR, type World } from "./helpers.ts";

const exec = promisify(execFile);
const servers: LiveServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

/** Two projects (both folders are named "repo") with one work each, and a live server on any free port. */
async function setup() {
  const worlds: World[] = [await makeWorld(), await makeWorld()];
  const [a, b] = worlds as [World, World];
  const ledgerOf = (root: string) => new Ledger(root, { logs: worlds.find((w) => w.root === root)!.logs });
  await ledgerOf(a.root).setWorkContext({ work_id: "alpha", purpose: "A 프로젝트의 목표" }, "cli");
  await ledgerOf(b.root).setWorkContext({ work_id: "beta", purpose: "B 프로젝트의 목표" }, "cli");
  const dir = await mkdtemp(join(tmpdir(), "kipu-live-"));
  const start = async () => {
    const s = await startLiveServer({ port: 0, dir, ledger: ledgerOf });
    servers.push(s);
    return s;
  };
  const page = (s: LiveServer, path: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${s.port}${path}`, { method: body ? "POST" : "GET", headers: { "x-kipu": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const state = async (s: LiveServer) => (await (await page(s, "/state")).json()) as { current: string; version: string; projects: { id: string; name: string }[] };
  const opened: string[] = [];
  const open = (root: string, startServer = () => {}) => openLive(root, { dir, startServer, openUrl: async (url) => void opened.push(url) });
  return { a, b, dir, start, page, state, opened, open, ledgerOf };
}

describe("live view: one window, one project's goal map at a time (like VS Code's Git Graph)", () => {
  it("starts the server once, opens one window, and switches it when view runs in another project", async () => {
    const t = await setup();
    await writeFile(join(t.dir, "server.json"), JSON.stringify({ port: 1, token: "gone", pid: 1 })); // a server that is gone
    let server: Promise<LiveServer> | undefined;
    const first = await t.open(t.a.root, () => void (server = t.start()));
    expect(first).toMatchObject({ started: true, switched: false });
    expect(t.opened).toEqual([first.url]); // no window yet: one is opened
    const s = await server!;

    let st = await t.state(s); // the window polls
    expect(st.projects).toHaveLength(1);
    const html = await (await t.page(s, `/graph/${st.current}`)).text();
    expect(html).toContain("A 프로젝트의 목표");

    const second = await t.open(t.b.root, () => expect.fail("the running server is reused"));
    expect(second).toMatchObject({ started: false, switched: true });
    expect(t.opened).toHaveLength(1); // the open window switches, no new tab
    st = await t.state(s);
    expect(st.projects.map((p) => p.name)).toEqual([expect.stringMatching(/^repo \(/), expect.stringMatching(/^repo \(/)]);
    const shown = await (await t.page(s, `/graph/${st.current}`)).text();
    expect(shown).toContain("B 프로젝트의 목표");
    expect(shown).not.toContain("A 프로젝트의 목표");

    await t.open(t.b.root); // the same project again is not a second entry
    expect((await t.state(s)).projects).toHaveLength(2);
    const back = await t.page(s, "/select", { id: st.projects[0]!.id }); // the picker
    expect(back.status).toBe(200);
    expect((await t.state(s)).current).toBe(st.projects[0]!.id);
  });

  it("the shown project's version changes when its ledger is written, so the window redraws", async () => {
    const t = await setup();
    const s = await t.start();
    await t.open(t.a.root);
    const before = await t.state(s);
    await t.ledgerOf(t.a.root).setWorkContext({ work_id: "alpha", next_action: "새 다음 행동", reason: "진행" }, "cli");
    const after = await t.state(s);
    expect(after.version).not.toBe(before.version);
    expect(await (await t.page(s, `/graph/${after.current}`)).text()).toContain("새 다음 행동");
  });

  it("answers only its own host, adds projects only with the token, and takes picker changes only from its page", async () => {
    const t = await setup();
    const s = await t.start();
    const raw = (headers: Record<string, string>, path = "/") =>
      new Promise<number>((resolve, reject) => request({ host: "127.0.0.1", port: s.port, path, headers }, (res) => resolve(res.statusCode!)).on("error", reject).end());
    expect(await raw({ host: `evil.example:${s.port}` })).toBe(403);
    expect(await raw({ host: `127.0.0.1:${s.port}` })).toBe(200);
    const open = (token: string) => fetch(`http://127.0.0.1:${s.port}/open`, { method: "POST", body: JSON.stringify({ root: t.a.root, token }) });
    expect((await open("wrong")).status).toBe(403);
    expect((await open(s.token)).status).toBe(200);
    const id = (await t.state(s)).current;
    expect((await fetch(`http://127.0.0.1:${s.port}/select`, { method: "POST", body: JSON.stringify({ id }) })).status).toBe(404); // no page header
    expect((await fetch(`http://127.0.0.1:${s.port}/state`)).status).toBe(404);
    expect((await t.page(s, "/graph/000000000000")).status).toBe(404);
  });

  it("from the CLI: view hands the project to the running window; --no-open still writes a snapshot file", async () => {
    const t = await setup();
    const s = await t.start();
    await t.open(t.a.root);
    await t.state(s); // a window is polling, so the CLI must not open a browser
    const cli = join(PKG_DIR, "src", "cli", "main.ts");
    const env = { ...t.b.env, KIPU_LIVE_DIR: t.dir, KIPU_NO_BROWSER: "1" }; // a broken test must not open a browser
    const call = exec(process.execPath, [cli, "view", "--root", t.b.root, "--purpose", "dev"], { env });
    call.child.stdin?.end(); // no graph JSON on stdin
    const { stdout } = await call;
    expect(stdout).toContain("the open window now shows this project");
    expect(await (await t.page(s, `/graph/${(await t.state(s)).current}`)).text()).toContain("B 프로젝트의 목표");
    await mkdir(join(t.b.root, ".kipu"), { recursive: true });
    const snapCall = exec(process.execPath, [cli, "view", "--root", t.b.root, "--no-open", "--purpose", "dev"], { env });
    snapCall.child.stdin?.end();
    const snap = await snapCall;
    expect(snap.stdout.trim()).toMatch(/view\.html$/);
  });
});
