// `watch`: the goal map kept on a terminal — one frame per change, key or resize, never wider than the screen.

import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { Ledger } from "../src/core/index.ts";
import { MapReader } from "../src/live/map.ts";
import { KeyDecoder } from "../src/live/keys.ts";
import { MapWatch, type Terminal } from "../src/live/watch.ts";
import { cellsOf } from "../src/view/cells.ts";
import { AnsiPalette, PlainPalette, pointOf, renderFrame } from "../src/view/frame.ts";
import type { MapRow } from "../src/view/text.ts";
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
  onEnd(_h: () => void) {}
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
/** wait until the condition holds (up to 3 s): the full suite runs many at once, and fixed waits are not enough */
async function until(ok: () => boolean) {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 30));
  return ok();
}

async function watching(cols = 80, height = 30) {
  const p = await project();
  const term = new FakeTerminal(cols, height);
  const watch = new MapWatch(new MapReader(p.world.root, p.ledger), p.ledger, term, new PlainPalette(), { setInterval: () => 0, clearInterval: () => {} });
  const running = watch.run();
  await until(() => term.screen[0]?.includes("next actions") ?? false); // the first read drawn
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
        for (const line of frame.lines) expect(cellsOf(strip(line)), `${columns}: ${strip(line)}`).toBeLessThanOrEqual(columns - 1);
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
    expect(await until(() => term.screen.join("\n").includes(`${decision} · decision current`))).toBe(true);
    expect(term.screen.some((l) => l.startsWith("╭─ x close"))).toBe(true);
    expect(term.screen.some((l) => l.includes("▸ "))).toBe(true);
    term.press("\r");
    expect(await until(() => !term.screen.join("\n").includes("x close"))).toBe(true);
    term.press("\r");
    expect(await until(() => term.screen.join("\n").includes("x close"))).toBe(true);
    term.press("x");
    expect(await until(() => !term.screen.join("\n").includes("x close"))).toBe(true);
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

describe("watch: bounds, keys and timing", () => {
  it("the frame fits any screen: more lanes than columns, under 20 columns, more waiting works than rows", () => {
    const wide: MapRow = { kind: "node", cells: Array.from({ length: 24 }, (_, i) => ({ text: "│", lane: i })), node: { work: "w", kind: "work_current", label: "Recorded as active", title: "t", at: "2026-11-28T10:00:00.000Z", lane: 0, glyph: "◉", head: true, ref: "w", refKind: "work" } };
    const waiting = Array.from({ length: 30 }, (_, i) => ({ work: `w${i}`, ask: "확인해 주세요", lane: i }));
    const open = { ref: "w", kind: "work" as const, point: "x", lane: 0, lines: Array.from({ length: 40 }, (_, i) => `line ${i} 한글 내용`), start: 0 };
    for (const columns of [5, 10, 19, 20, 40]) {
      for (const rows of [4, 10, 24]) {
        const frame = renderFrame({ root: "repo", rows: [wide, wide, wide], waiting }, { columns, rows, folded: true, offset: 0, selected: 0, open }, new AnsiPalette(true));
        expect(frame.lines.length, `${columns}x${rows}`).toBeLessThanOrEqual(rows);
        for (const line of frame.lines) expect(cellsOf(strip(line)), `${columns}x${rows}: ${strip(line)}`).toBeLessThanOrEqual(Math.max(1, columns - 1));
      }
    }
    const tall = renderFrame({ root: "repo", rows: [wide], waiting }, { columns: 80, rows: 24, folded: true, offset: 0, selected: 0, open: null }, new PlainPalette());
    expect(tall.lines.join("\n")).toMatch(/\(\+25 more waiting\)/);
  });

  it("decodes several keys in one read, sequences cut in two, application-mode arrows, Home/End variants and Esc", () => {
    const d = new KeyDecoder();
    expect(d.feed("jq")).toEqual(["j", "q"]);
    expect(d.feed("\x1b[B\x1b[B")).toEqual(["down", "down"]);
    expect(d.feed("\x1b[")).toEqual([]);
    expect(d.feed("A")).toEqual(["up"]);
    expect(d.feed("\x1bOB\x1bOA")).toEqual(["down", "up"]);
    expect(d.feed("\x1b[1~\x1b[4~\x1bOH\x1b[F\x1b[5~\x1b[6~")).toEqual(["home", "end", "home", "end", "pageup", "pagedown"]);
    expect(d.feed("j\x03")).toEqual(["j", "interrupt"]);
    expect(d.feed("\r")).toEqual(["enter"]);
    // a read ending in Esc waits: the rest of a sequence may follow, else flush() makes it the Esc key
    expect(d.feed("\x1b")).toEqual([]);
    expect(d.feed("[B")).toEqual(["down"]);
    expect(d.feed("\x1b")).toEqual([]);
    expect(d.feed("OB")).toEqual(["down"]);
    expect(d.feed("j\x1b")).toEqual(["j"]);
    expect(d.waiting).toBe(true);
    expect(d.flush()).toEqual(["escape"]);
    expect(d.waiting).toBe(false);
    expect(d.feed("\x1bx")).toEqual(["escape", "x"]);
    expect(d.feed("\x1b[99Z")).toEqual([]); // unknown sequences are dropped whole
    expect(d.feed("\x1b[\x03")).toEqual(["interrupt"]); // Ctrl-C inside an unfinished sequence still quits
  });

  it("keys typed together are all handled: j then q in one read quits", async () => {
    const { term, running } = await watching();
    term.press("jq");
    await running;
    expect(term.stopped).toBe(true);
  });

  it("one read at a time, a newer answer is never replaced by an older one, and nothing is drawn after quitting", async () => {
    const p = await project();
    const real = new MapReader(p.world.root, p.ledger);
    const pending: Array<() => void> = [];
    let reads = 0;
    const reader = { read: async (o: Parameters<MapReader["read"]>[0]) => { reads++; await new Promise<void>((r) => pending.push(r)); return real.read(o); } } as unknown as MapReader;
    const term = new FakeTerminal();
    const watch = new MapWatch(reader, p.ledger, term, new PlainPalette(), { setInterval: () => 0, clearInterval: () => {} });
    const running = watch.run();
    await until(() => pending.length === 1);
    void watch.refresh();
    void watch.refresh(); // both during the first read: one more read after it, not two in parallel
    expect(reads).toBe(1);
    pending.shift()!();
    expect(await until(() => reads === 2 && pending.length === 1)).toBe(true);
    pending.shift()!();
    expect(await until(() => term.screen.join("\n").includes("launch"))).toBe(true);
    await settle();
    expect(reads).toBe(2);
    // quit while a read is running: its answer draws nothing
    void watch.refresh();
    await until(() => pending.length === 1);
    term.press("q");
    await running;
    const frames = term.out.length;
    pending.shift()!();
    await new Promise((r) => setTimeout(r, 300)); // time for the late answer to arrive
    expect(term.out.length).toBe(frames);
  });

  it("Esc closes; n stops at the last page so p works at once; another row of the open work only moves the mark; PgDn moves one page", async () => {
    const p = await project();
    for (let i = 0; i < 30; i++) await p.ledger.setWorkContext({ work_id: "launch", next_action: `단계 ${i}`, reason: `이유 ${i}` }, "cli");
    let shows = 0;
    const counting = Object.create(p.ledger) as Ledger;
    counting.show = async (id, kind) => {
      shows++;
      return p.ledger.show(id, kind);
    };
    const term = new FakeTerminal(80, 20);
    const watch = new MapWatch(new MapReader(p.world.root, p.ledger), counting, term, new PlainPalette(), { setInterval: () => 0, clearInterval: () => {} });
    const running = watch.run();
    await settle();
    term.press("f"); // show next-action changes: many rows of launch
    await settle();
    for (let i = 0; i < 20 && !term.screen.some((l) => l.includes("› ") && l.includes(" launch ")); i++) {
      term.press("j");
      await settle();
    }
    term.press("\r");
    expect(await until(() => term.screen.join("\n").includes("x close"))).toBe(true);
    expect(shows).toBe(1);
    for (let i = 0; i < 10; i++) term.press("n");
    await settle();
    const last = term.screen.find((l) => l.includes("lines "))!;
    term.press("p");
    await settle();
    expect(term.screen.find((l) => l.includes("lines "))).not.toBe(last);
    // another row of launch: the mark moves, the record is not read again
    term.press("j");
    await settle();
    term.press("\r");
    await settle();
    expect(shows).toBe(1);
    expect(term.screen.join("\n")).toContain("x close");
    term.press("\x1b"); // Esc alone: after a moment with nothing following, it closes
    expect(await until(() => !term.screen.join("\n").includes("x close"))).toBe(true);
    const before = term.screen[0];
    term.press("\x1b[6~");
    await settle();
    expect(term.screen[0]).not.toBe(before); // the header says which rows
    expect(term.screen[0]).toMatch(/rows \d+–\d+ of \d+/);
    term.press("q");
    await running;
  });

  it("a record still opening when the person quits draws nothing afterwards", async () => {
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
    term.press("q");
    await running;
    const frames = term.out.length;
    release();
    await settle();
    expect(term.out.length).toBe(frames);
  });

  it("an arrow cut right after Esc moves the selection and leaves the record open", async () => {
    const { term, running } = await watching();
    term.press("\r");
    expect(await until(() => term.screen.join("\n").includes("x close"))).toBe(true);
    term.press("\x1b");
    term.press("[B"); // the rest of the arrow, before the Esc wait ends
    await settle();
    await settle();
    expect(term.screen.join("\n")).toContain("x close");
    term.press("q");
    await running;
  });

  it("the time column stays in line on the selected and the open row", async () => {
    const { world, ledger, decision } = await project();
    const answer = await new MapReader(world.root, ledger).read({ format: "rows" });
    if (answer.status !== "ok") throw new Error("expected a map");
    const row = answer.rows.find((r) => r.node?.ref === decision)!;
    const frame = renderFrame(answer, { columns: 120, rows: Infinity, folded: false, offset: 0, selected: 1, open: { ref: decision, kind: "decision", point: pointOf(row), lane: 0, lines: ["x"], start: 0 } }, new PlainPalette());
    const columns = frame.lines.map((l) => l.search(/\d\d-\d\d \d\d:\d\d/)).filter((i) => i >= 0);
    expect(columns.length).toBeGreaterThan(2);
    expect(new Set(columns).size).toBe(1);
    expect(frame.lines.some((l) => l.includes("› "))).toBe(true);
    expect(frame.lines.some((l) => l.includes("▸ "))).toBe(true);
  });

  it("notes a start and each opened record for the usage log, and a failing log never stops the map", async () => {
    const p = await project();
    const notes: string[] = [];
    const term = new FakeTerminal();
    const watch = new MapWatch(new MapReader(p.world.root, p.ledger), p.ledger, term, new PlainPalette(), {
      setInterval: () => 0,
      clearInterval: () => {},
      log: (tool) => {
        notes.push(tool);
        if (tool === "watch_open") throw new Error("disk full");
      },
    });
    const running = watch.run();
    await until(() => term.screen[0]?.includes("next actions") ?? false);
    term.press("\r");
    expect(await until(() => term.screen.join("\n").includes("x close"))).toBe(true);
    term.press("\r"); // closing is not an open
    await settle();
    term.press("q");
    await running;
    expect(notes).toEqual(["watch_start", "watch_open"]);
  });
});
