// The goal map kept on a terminal screen: read again every few seconds (an unchanged ledger costs one directory
// walk), redrawn on a change, a key or a resize. The person moves along the rows, opens one record on Enter, folds
// next-action changes and pages. What it draws is renderFrame; where it draws is a Terminal.

import type { Ledger } from "../core/ledger.ts";
import { recordDetailText } from "../view/detail-text.ts";
import { type MapScreen, type OpenRecord, type Palette, pointOf, renderFrame, visibleRows } from "../view/frame.ts";
import type { MapRow } from "../view/text.ts";
import type { MapReader } from "./map.ts";

/** A screen to draw on and the keys typed into it. */
export interface Terminal {
  columns(): number;
  rows(): number;
  write(text: string): void;
  onKey(handler: (key: string) => void): void;
  onResize(handler: () => void): void;
  start(): void;
  stop(): void;
}

/** A process's own terminal: the alternate screen, raw keys, the cursor hidden until it stops. */
export class ProcessTerminal implements Terminal {
  readonly #in: NodeJS.ReadStream;
  readonly #out: NodeJS.WriteStream;

  constructor(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout) {
    this.#in = input;
    this.#out = output;
  }

  columns() {
    return this.#out.columns || 80;
  }
  rows() {
    return this.#out.rows || 24;
  }
  write(text: string) {
    this.#out.write(text);
  }
  onKey(handler: (key: string) => void) {
    this.#in.on("data", (data: Buffer) => handler(data.toString("utf8")));
  }
  onResize(handler: () => void) {
    this.#out.on("resize", handler);
  }
  start() {
    this.#out.write("\x1b[?1049h\x1b[?25l");
    if (this.#in.isTTY) this.#in.setRawMode(true);
    this.#in.resume();
  }
  stop() {
    if (this.#in.isTTY) this.#in.setRawMode(false);
    this.#in.pause();
    this.#out.write("\x1b[?25h\x1b[?1049l");
  }
}

export interface WatchOptions {
  pollMs?: number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

const KEY = { up: "\x1b[A", down: "\x1b[B", pageUp: "\x1b[5~", pageDown: "\x1b[6~", home: "\x1b[H", end: "\x1b[F", ctrlC: "\x03" } as const;

export class MapWatch {
  readonly #reader: MapReader;
  readonly #ledger: Ledger;
  readonly #term: Terminal;
  readonly #palette: Palette;
  readonly #opts: Required<WatchOptions>;
  #map: MapScreen | null = null;
  #version: string | undefined;
  #notice: string | undefined;
  #folded = true;
  #offset = 0;
  #selected = -1;
  /** the selected row's point, to find it again after the map is read anew */
  #selectedPoint = "";
  #open: OpenRecord | null = null;
  /** the last opening asked for: an older one finishing late does not replace it */
  #seq = 0;
  #done: (() => void) | null = null;

  constructor(reader: MapReader, ledger: Ledger, terminal: Terminal, palette: Palette, opts: WatchOptions = {}) {
    this.#reader = reader;
    this.#ledger = ledger;
    this.#term = terminal;
    this.#palette = palette;
    this.#opts = { pollMs: opts.pollMs ?? 2_000, setInterval: opts.setInterval ?? ((fn, ms) => setInterval(fn, ms)), clearInterval: opts.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)) };
  }

  /** Draw until the person quits (q or Ctrl-C). */
  async run(): Promise<void> {
    this.#term.start();
    this.#term.write("\x1b[HReading the map…\x1b[J"); // the first read can take a moment
    const finished = new Promise<void>((resolve) => (this.#done = resolve));
    this.#term.onKey((key) => void this.key(key));
    this.#term.onResize(() => this.draw());
    const timer = this.#opts.setInterval(() => void this.refresh(), this.#opts.pollMs);
    try {
      await this.refresh();
      await finished;
    } finally {
      this.#opts.clearInterval(timer);
      this.#term.stop();
    }
  }

  /** Read the map again; draw when it changed. */
  async refresh(): Promise<void> {
    try {
      const answer = await this.#reader.read({ format: "rows", ...(this.#version ? { since: this.#version } : {}) });
      this.#notice = undefined;
      if (answer.status === "ok") {
        this.#version = answer.version;
        this.#map = { root: answer.root, rows: answer.rows, waiting: answer.waiting };
        this.#reselect();
      } else if (!this.#map) return;
      else if (answer.status === "unchanged") return;
    } catch (error) {
      this.#notice = `Could not read the map: ${String(error).slice(0, 200)}`;
    }
    this.draw();
  }

  #rows() {
    return this.#map ? visibleRows(this.#map.rows, this.#folded) : [];
  }

  /** The selected row again after the rows changed: the same point, else the nearest row that opens a record. */
  #reselect() {
    const rows = this.#rows();
    const again = this.#selectedPoint ? rows.findIndex((r) => pointOf(r) === this.#selectedPoint) : -1;
    this.#selected = again >= 0 ? again : this.#nearest(rows, Math.min(Math.max(0, this.#selected), rows.length - 1), 1);
    this.#selectedPoint = pointOf(rows[this.#selected]);
  }

  /** The first row from `from` on (in direction `step`) that opens a record; else the other way; else -1. */
  #nearest(rows: MapRow[], from: number, step: 1 | -1): number {
    for (const s of [step, -step]) for (let i = from; i >= 0 && i < rows.length; i += s) if (rows[i]?.node?.ref) return i;
    return -1;
  }

  #move(step: 1 | -1, count = 1) {
    const rows = this.#rows();
    let at = this.#selected;
    for (let n = 0; n < count; n++) {
      let i = at + step;
      while (i >= 0 && i < rows.length && !rows[i]?.node?.ref) i += step;
      if (i < 0 || i >= rows.length) break;
      at = i;
    }
    this.#select(at);
  }

  #select(at: number) {
    const rows = this.#rows();
    if (at < 0 || at >= rows.length) return;
    this.#selected = at;
    this.#selectedPoint = pointOf(rows[at]);
    const { room, offset } = this.#frame();
    if (at < offset) this.#offset = at;
    else if (at >= offset + room) this.#offset = at - room + 1;
  }

  #frame() {
    return renderFrame(this.#map ?? { root: "", rows: [], waiting: [] }, { columns: this.#term.columns(), rows: this.#term.rows(), folded: this.#folded, offset: this.#offset, selected: this.#selected, open: this.#open, ...(this.#notice ? { notice: this.#notice } : {}) }, this.#palette);
  }

  draw(): void {
    if (!this.#map && !this.#notice) return;
    const frame = this.#frame();
    this.#offset = frame.offset;
    this.#term.write(`\x1b[H${frame.lines.map((l) => `${l}\x1b[K`).join("\r\n")}\x1b[J`);
  }

  async key(key: string): Promise<void> {
    const { room, window } = this.#frame();
    switch (key) {
      case "q":
      case KEY.ctrlC:
        this.#done?.();
        return;
      case KEY.up:
      case "k":
        this.#move(-1);
        break;
      case KEY.down:
      case "j":
        this.#move(1);
        break;
      case KEY.pageUp:
        this.#offset = Math.max(0, this.#offset - room);
        this.#move(-1, room);
        break;
      case KEY.pageDown:
        this.#offset += room;
        this.#move(1, room);
        break;
      case KEY.home:
      case "g":
        this.#select(this.#nearest(this.#rows(), 0, 1));
        break;
      case KEY.end:
      case "G":
        this.#select(this.#nearest(this.#rows(), this.#rows().length - 1, -1));
        break;
      case "f":
        this.#folded = !this.#folded;
        this.#reselect();
        this.#select(this.#selected);
        break;
      case "x":
        this.#close();
        break;
      case "n":
        if (this.#open) this.#open = { ...this.#open, start: this.#open.start + window };
        break;
      case "p":
        if (this.#open) this.#open = { ...this.#open, start: Math.max(0, this.#open.start - window) };
        break;
      case "\r":
      case "\n":
        await this.#choose();
        return;
      default:
        return;
    }
    this.draw();
  }

  #close() {
    this.#seq++;
    this.#open = null;
  }

  /** Enter: open the selected row's record; on the row already open, close it. */
  async #choose(): Promise<void> {
    const row = this.#rows()[this.#selected];
    const ref = row?.node?.ref;
    if (!row?.node || !ref) return;
    const point = pointOf(row);
    if (this.#open && this.#open.ref === ref && this.#open.kind === row.node.refKind && this.#open.point === point) {
      this.#close();
      this.draw();
      return;
    }
    const seq = ++this.#seq;
    let lines: string[];
    try {
      const record = await this.#ledger.show(ref, row.node.refKind);
      lines = record ? recordDetailText(record).split("\n") : [`${ref}: no such record any more`];
    } catch (error) {
      lines = [`Could not open ${ref}: ${String(error).slice(0, 200)}`];
    }
    if (seq !== this.#seq) return;
    this.#open = { ref, kind: row.node.refKind, point, lane: row.node.lane, lines, start: 0 };
    this.#select(this.#selected); // the box takes rows: keep the selected row on the page
    this.draw();
  }
}
