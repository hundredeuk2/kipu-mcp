import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { Ledger } from "../src/core/ledger.ts";
import { layoutGoalMap } from "../src/view/layout.ts";
import { parseGraph } from "../src/view/model.ts";
import { MapReader } from "../src/live/map.ts";
import { makeWorld, PKG_DIR } from "./helpers.ts";

const exec = promisify(execFile);
const CLI = join(PKG_DIR, "src", "cli", "main.ts");

/** shop: product (top level) → cart (active), search (done) */
async function shop() {
  const world = await makeWorld({ logs: false });
  const ledger = new Ledger(world.root, { logs: world.logs });
  await ledger.setWorkContext({ work_id: "product", purpose: "쇼핑몰 출시", top_level: true }, "cli");
  await ledger.setWorkContext({ work_id: "cart", purpose: "장바구니", parent: "product", next_action: "결제 연동" }, "cli");
  await ledger.setWorkContext({ work_id: "search", purpose: "검색", parent: "product" }, "cli");
  await ledger.setWorkContext({ work_id: "search", status: "done", reason: "출시" }, "cli");
  return { world, ledger };
}

describe("map: one read for every host that shows the goal map beside the product", () => {
  it("answers terminal rows with the map's labels, and only the version while the ledger is unchanged", async () => {
    const { world, ledger } = await shop();
    const first = await new MapReader(world.root, ledger).read({ format: "rows" });
    if (first.status !== "ok" || first.format !== "rows") throw new Error("expected rows");
    const nodes = first.rows.flatMap((r) => (r.node ? [r.node] : []));
    expect(nodes.filter((n) => n.head).map((n) => n.work).sort()).toEqual(["cart", "product", "search"]); // one head per work
    expect(nodes).toContainEqual(expect.objectContaining({ work: "cart", label: "Work created", title: "장바구니" }));
    expect(nodes.at(-1)).toMatchObject({ kind: "ledger_start", glyph: "◆" }); // grows out of the start node
    expect(nodes.find((n) => n.work === "search" && n.head)?.glyph).toBe("■");
    expect(first.rows.some((r) => r.kind === "link" && r.cells.some((c) => c.text === "─"))).toBe(true); // a branch turns
    // an open work's head says what to do now; a closed one says what it was for
    expect(nodes.find((n) => n.work === "cart" && n.head)?.title).toBe("결제 연동");
    expect(nodes.find((n) => n.work === "search" && n.head)?.title).toBe("검색");
    expect(first.waiting).toEqual([]);

    expect(await new MapReader(world.root, ledger).read({ format: "rows", since: first.version })).toEqual({ status: "unchanged", version: first.version });
    await ledger.setWorkContext({ work_id: "cart", next_action: "쿠폰", reason: "진행" }, "cli");
    const after = await new MapReader(world.root, ledger).read({ format: "rows", since: first.version });
    expect(after.status).toBe("ok");
    expect(after.version).not.toBe(first.version);
  });

  it("joins records of one lane with a line, solid from the moment the work was recorded", async () => {
    const world = await makeWorld({ logs: false });
    const ledger = new Ledger(world.root, { logs: world.logs });
    await ledger.setWorkContext({ work_id: "solo", purpose: "혼자 가는 작업", top_level: true, next_action: "하나" }, "cli");
    await ledger.setWorkContext({ work_id: "solo", next_action: "둘", reason: "진행" }, "cli");
    const map = await new MapReader(world.root, ledger).read({ format: "rows" });
    if (map.status !== "ok" || map.format !== "rows") throw new Error("expected rows");
    expect(map.lanes).toBe(1);
    const nodeRows = map.rows.flatMap((r, i) => (r.kind === "node" ? [i] : []));
    // no branch at all, still a line between every two records
    for (let k = 1; k < nodeRows.length; k++) expect(nodeRows[k]! - nodeRows[k - 1]!).toBe(2);
    const between = (label: string) => map.rows[map.rows.findIndex((r) => r.node?.label === label) + 1]!.cells[0]!.text;
    expect(between("Next action changed")).toBe("│"); // after the work was recorded: solid
    // the top-level mark set in the creating call is part of the creation: no row of its own
    expect(map.rows.some((r) => r.node?.label === "Top-level confirmation changed")).toBe(false);
    expect(between("Work created")).toBe("┆"); // before the work existed, from the ledger's start
  });

  it("puts what waits for the person above the map, and on its work's head", async () => {
    const { world, ledger } = await shop();
    await ledger.setWorkContext({ work_id: "cart", waiting_on_user: "결제사 선택", reason: "선택지 둘" }, "cli");
    const map = await new MapReader(world.root, ledger).read({ format: "rows" });
    if (map.status !== "ok" || map.format !== "rows") throw new Error("expected rows");
    expect(map.waiting).toEqual([{ work: "cart", ask: "결제사 선택", lane: expect.any(Number) }]);
    const heads = map.rows.flatMap((r) => (r.node?.head ? [r.node] : []));
    expect(heads.find((n) => n.work === "cart")?.waiting).toBe("결제사 선택");
    expect(heads.find((n) => n.work === "search")).not.toHaveProperty("waiting");
    await ledger.setWorkContext({ work_id: "cart", waiting_on_user: "", reason: "골랐음" }, "cli");
    const none = await new MapReader(world.root, ledger).read({ format: "rows" });
    expect(none.status === "ok" && none.waiting).toEqual([]);
  });

  it("from the CLI: one JSON line, no_project outside a repository, and a bad format is refused", async () => {
    const { world } = await shop();
    const run = (args: string[], cwd: string) => exec(process.execPath, [CLI, "map", ...args], { cwd, env: world.env });
    const { stdout } = await run(["--format", "rows"], world.root);
    expect(stdout.trim().split("\n")).toHaveLength(1);
    const answer = JSON.parse(stdout) as { status: string; version: string };
    expect(answer.status).toBe("ok");
    expect(JSON.parse((await run(["--since", answer.version], world.root)).stdout)).toEqual({ status: "unchanged", version: answer.version });
    const outside = await mkdtemp(join(tmpdir(), "kipu-norepo-"));
    expect(JSON.parse((await run([], outside)).stdout)).toEqual({ status: "no_project" });
    await expect(run(["--format", "svg"], world.root)).rejects.toThrow();
    await expect(run(["--format", "html"], world.root)).rejects.toThrow(); // the map page is gone: panels draw rows
  });

  it("a goal link set when the work is created is part of the creation; one set later keeps its row", async () => {
    const world = await makeWorld({ logs: false });
    let t = Date.parse("2026-11-28T09:00:00.000Z");
    const ledger = new Ledger(world.root, { logs: world.logs, now: () => new Date((t += 1000)) });
    await ledger.setWorkContext({ work_id: "goal", purpose: "목표", top_level: true }, "cli");
    await ledger.setWorkContext({ work_id: "child", purpose: "함께 만든 하위", parent: "goal" }, "cli");
    await ledger.setWorkContext({ work_id: "late", purpose: "나중에 묶인 하위" }, "cli");
    t += 3_600_000;
    await ledger.setWorkContext({ work_id: "late", parent: "goal", reason: "목표 아래로" }, "cli");
    // a separate call one second after the creation is still a later link, not part of the creation
    await ledger.setWorkContext({ work_id: "soon", purpose: "곧바로 묶인 하위" }, "cli");
    await ledger.setWorkContext({ work_id: "soon", parent: "goal", reason: "바로 이어서" }, "cli");
    const map = await new MapReader(world.root, ledger).read({ format: "rows" });
    if (map.status !== "ok") throw new Error("expected rows");
    const links = map.rows.filter((r) => r.node?.label === "Parent link changed").map((r) => r.node!.work);
    expect(links.sort()).toEqual(["late", "soon"]);
    // its row keeps the recorded time, so the line is solid from then on (not an undated late link)
    const soon = map.rows.find((r) => r.node?.work === "soon" && r.node.label === "Parent link changed")!;
    expect(soon.node!.at).toBeTruthy();
    // folded creation rows are not 'ignored' records: that count is for kinds or works the map cannot read
    expect(layoutGoalMap(parseGraph(await ledger.goalGraph({ activity: false }))).ignoredEvents).toBe(0);
  });
});
