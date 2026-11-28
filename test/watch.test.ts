// `watch`: the goal map kept on a terminal — one frame per change, key or resize, never wider than the screen.

import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { Ledger } from "../src/core/index.ts";
import { MapReader } from "../src/live/map.ts";
import { MapWatch, type Terminal } from "../src/live/watch.ts";
import { cellsOf } from "../src/view/cells.ts";
import { AnsiPalette, PlainPalette, renderFrame } from "../src/view/frame.ts";
import { makeWorld, PKG_DIR } from "./helpers.ts";

const exec = promisify(execFile);
const CLI = join(PKG_DIR, "src", "cli", "main.ts");
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

async function project() {
  const world = await makeWorld({ logs: false });
  const ledger = new Ledger(world.root, { logs: world.logs });
  await ledger.setWorkContext({ work_id: "launch", purpose: "0.2.0을 내놓는다", next_action: "watch", top_level: true }, "cli");
  await ledger.setWorkContext({ work_id: "payment-module-replacement-with-a-rather-long-work-name-64-chars", purpose: "결제 모듈을 토스로 교체하고 정산 흐름까지 다시 짠다", parent: "launch", waiting_on_user: "토스 계약서 확인해 주세요" }, "cli");
  const d = await ledger.recordDecision({ work_id: "payment-module-replacement-with-a-rather-long-work-name-64-chars", choice: "Toss로 간다", reason: "수수료가 낮다", decided_by: "agent" }, "cli");
  return { world, ledger, decision: d.decision.id };
}

class FakeTerminal implements Terminal {
  out: string[] = [];
  #key: (k: string) => void = () => {};
  #resize: () => void = () => {};
  stopped = false;
  cols: number;
  height: number;
  constructor(cols = 80, height = 30) {
    this.cols = cols;
    this.height = height;
  }
  columns() {
    return this.cols;
  }
  rows() {
    return this.height;
  }
  write(text: string) {
    this.out.push(text);
  }
  onKey(h: (k: string) => void) {
    this.#key = h;
  }
  onResize(h: () => void) {
    this.#resize = h;
  }
  start() {}
  stop() {
    this.stopped = true;
  }
  press(k: string) {
    this.#key(k);
  }
  resize(cols: number) {
    this.cols = cols;
    this.#resize();
  }
  /** the last frame, as plain lines */
  get screen() {
    return strip(this.out.at(-1) ?? "").split(/\r?\n/);
  }
}

const settle = () => new Promise((r) => setTimeout(r, 30));

async function watching(cols = 80, height = 30) {
  const p = await project();
  const term = new FakeTerminal(cols, height);
  const watch = new MapWatch(new MapReader(p.world.root, p.ledger), p.ledger, term, new PlainPalette(), { setInterval: () => 0, clearInterval: () => {} });
  const running = watch.run();
  await settle();
  return { ...p, term, watch, running };
}

describe("watch: the frame", () => {
  it("no line is wider than the screen, at any width, with the waiting list and an opened record", async () => {
    const { world, ledger, decision } = await project();
    const answer = await new MapReader(world.root, ledger).read({ format: "rows" });
    if (answer.status !== "ok") throw new Error("expected a map");
    const record = (await ledger.show(decision))!;
    const lines = (await import("../src/view/detail-text.ts")).recordDetailText(record).split("\n");
    for (const columns of [20, 30, 45, 60, 80, 120]) {
      for (const palette of [new PlainPalette(), new AnsiPalette(true), new AnsiPalette(false)]) {
        const frame = renderFrame(answer, { columns, rows: 24, folded: false, offset: 0, selected: 1, open: { ref: decision, kind: "decision", point: "x", lane: 1, lines, start: 0 } }, palette);
        for (const line of frame.lines) expect(cellsOf(strip(line)), `${columns}: ${strip(line)}`).toBeLessThanOrEqual(Math.max(20, columns) - 1);
        expect(frame.lines.length).toBeLessThanOrEqual(24);
      }
    }
  });

  it("plain text has no escapes; colour uses the lane's colour, 24-bit or the nearest of 256", async () => {
    const { world, ledger } = await project();
    const answer = await new MapReader(world.root, ledger).read({ format: "rows" });
    if (answer.status !== "ok") throw new Error("expected a map");
    const state = { columns: 100, rows: Infinity, folded: true, offset: 0, selected: -1, open: null };
    expect(renderFrame(answer, state, new PlainPalette()).lines.join("\n")).not.toContain("\x1b");
    expect(renderFrame(answer, state, new AnsiPalette(true)).lines.join("\n")).toContain("\x1b[38;2;76;141;255m");
    expect(renderFrame(answer, state, new AnsiPalette(false)).lines.join("\n")).toMatch(/\x1b\[38;5;\d+m/);
    const text = renderFrame(answer, state, new PlainPalette()).lines.join("\n");
    expect(text).toContain("Waiting on you");
    expect(text).toContain("토스 계약서 확인해 주세요");
  });
});

describe("watch: on a terminal", () => {
  it("draws the map, moves the selection, opens a record on Enter, closes it on Enter again or x, quits on q", async () => {
    const { term, running, decision } = await watching();
    expect(term.screen[0]).toContain("next actions folded");
    expect(term.screen.join("\n")).toContain("› ");
    const at = () => term.screen.findIndex((l) => l.includes("› ") || l.includes("▸ "));
    const first = at();
    term.press("\x1b[B");
    await settle();
    expect(at()).toBeGreaterThan(first);
    // open the decision row
    for (let i = 0; i < 10 && !term.screen.some((l) => l.includes("› ") && l.includes("Toss로 간다")); i++) {
      term.press("j");
      await settle();
    }
    term.press("\r");
    await settle();
    expect(term.screen.join("\n")).toContain(`${decision} · decision current`);
    expect(term.screen.some((l) => l.startsWith("╭─ x close"))).toBe(true);
    expect(term.screen.some((l) => l.includes("▸ "))).toBe(true);
    term.press("\r");
    await settle();
    expect(term.screen.join("\n")).not.toContain("x close");
    term.press("\r");
    await settle();
    term.press("x");
    await settle();
    expect(term.screen.join("\n")).not.toContain("x close");
    term.press("q");
    await running;
    expect(term.stopped).toBe(true);
  });

  it("f shows the next-action changes; a resize redraws at the new width", async () => {
    const { term, running } = await watching();
    term.press("f");
    await settle();
    expect(term.screen[0]).toContain("next actions shown");
    term.resize(40);
    await settle();
    for (const line of term.screen) expect(cellsOf(line)).toBeLessThanOrEqual(39);
    term.press("q");
    await running;
  });

  it("a new record appears on the next read; an unchanged ledger draws nothing", async () => {
    const { term, running, watch, ledger } = await watching();
    const frames = term.out.length;
    await watch.refresh();
    expect(term.out.length).toBe(frames);
    await ledger.setWorkContext({ work_id: "docs", purpose: "문서 정리", top_level: true }, "cli");
    await watch.refresh();
    expect(term.out.length).toBe(frames + 1);
    expect(term.screen.join("\n")).toContain("docs");
    term.press("q");
    await running;
  });

  it("a record still opening when x is pressed stays closed", async () => {
    const p = await project();
    let release: () => void = () => {};
    const slow = Object.create(p.ledger) as Ledger;
    slow.show = async (id, kind) => {
      await new Promise<void>((r) => (release = r));
      return p.ledger.show(id, kind);
    };
    const term = new FakeTerminal();
    const watch = new MapWatch(new MapReader(p.world.root, p.ledger), slow, term, new PlainPalette(), { setInterval: () => 0, clearInterval: () => {} });
    const running = watch.run();
    await settle();
    term.press("\r");
    await settle();
    term.press("x");
    release();
    await settle();
    expect(term.screen.join("\n")).not.toContain("x close");
    term.press("q");
    await running;
  });
});

describe("watch: the command", () => {
  it("prints the map once when the output is not a terminal, without escapes; outside a repository it says so", async () => {
    const { world } = await project();
    const { stdout } = await exec(process.execPath, [CLI, "watch"], { cwd: world.root, env: { ...world.env, COLUMNS: "70" } });
    expect(stdout).toContain("Waiting on you");
    expect(stdout).not.toContain("\x1b");
    for (const line of stdout.trimEnd().split("\n")) expect(cellsOf(line)).toBeLessThanOrEqual(69);
    await expect(exec(process.execPath, [CLI, "watch", "--once"], { cwd: world.base, env: world.env })).rejects.toMatchObject({ code: 2 });
  });
});
