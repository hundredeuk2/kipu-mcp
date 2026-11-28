// The goal map kept on a terminal screen: read again every few seconds (an unchanged ledger costs one directory
// walk), redrawn on a change, a key or a resize. The person moves along the rows, opens one record on Enter, folds
// next-action changes and pages. What it draws is renderFrame; where it draws is a Terminal. Once stopped, nothing
// still running draws again: the terminal is the person's shell by then.

import type { Ledger } from "../core/ledger.ts";
import { recordDetailText } from "../view/detail-text.ts";
import { type MapScreen, type OpenRecord, type Palette, pointOf, renderFrame, visibleRows } from "../view/frame.ts";
import type { MapRow } from "../view/text.ts";
import { type Key, KeyDecoder } from "./keys.ts";
import type { MapReader } from "./map.ts";

/** A screen to draw on and the keys typed into it. */
export interface Terminal {
  columns(): number;
  rows(): number;
  write(text: string): void;
  /** raw input chunks; several keys may come in one */
  onKey(handler: (chunk: string) => void): void;
  onResize(handler: () => void): void;
  /** a signal asks the program to end: the terminal is restored before it is called */
  onEnd(handler: () => void): void;
  start(): void;
  /** restore the terminal and drop every handler; calling it again does nothing */
  stop(): void;
}

/** A process's own terminal: the alternate screen, raw keys, the cursor hidden until it stops, also on a signal. */
export class ProcessTerminal implements Terminal {
  static readonly SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  readonly #in: NodeJS.ReadStream;
  readonly #out: NodeJS.WriteStream;
  #wasRaw = false;
  #running = false;
  #key: ((data: Buffer) => void) | null = null;
  #resize: (() => void) | null = null;
  #end: () => void = () => {};
  readonly #signal = (signal: NodeJS.Signals) => {
    this.stop();
    this.#end();
    process.exit(128 + ({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as Record<string, number>)[signal]!);
  };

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
    if (this.#running) this.#out.write(text);
  }
  onKey(handler: (chunk: string) => void) {
    this.#key = (data) => handler(data.toString("utf8"));
    this.#in.on("data", this.#key);
  }
  onResize(handler: () => void) {
    this.#resize = handler;
    this.#out.on("resize", handler);
  }
  onEnd(handler: () => void) {
    this.#end = handler;
  }
  start() {
    this.#running = true;
    for (const s of ProcessTerminal.SIGNALS) process.on(s, this.#signal);
    this.#out.write("\x1b[?1049h\x1b[?25l");
    this.#wasRaw = !!this.#in.isRaw;
    if (this.#in.isTTY) this.#in.setRawMode(true);
    this.#in.resume();
  }
  stop() {
    if (!this.#running) return;
    this.#running = false;
    for (const s of ProcessTerminal.SIGNALS) process.off(s, this.#signal);
    if (this.#key) this.#in.off("data", this.#key);
    if (this.#resize) this.#out.off("resize", this.#resize);
    if (this.#in.isTTY) this.#in.setRawMode(this.#wasRaw);
    this.#in.pause();
    this.#out.write("\x1b[?25h\x1b[?1049l");
  }
}

export interface WatchOptions {
  pollMs?: number;
  /** how long a lone Esc waits for the rest of a sequence before it counts as the Esc key */
  escapeMs?: number;
  /** notes a use for the usage log (`watch_start`, `watch_open`); never content */
  log?: (tool: string) => Promise<unknown> | void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

export class MapWatch {
  readonly #reader: MapReader;
  readonly #ledger: Ledger;
  readonly #term: Terminal;
  readonly #palette: Palette;
  readonly #opts: Required<WatchOptions>;
  readonly #decoder = new KeyDecoder();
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
  /** one read of the map at a time; a poll during one asks for one more after it */
  #reading: Promise<void> | null = null;
  #again = false;
  /** keys are handled one after another, in the order typed */
  #keys: Promise<void> = Promise.resolve();
  #stopped = false;
  #escape: ReturnType<typeof setTimeout> | undefined;
  #done: (() => void) | null = null;

  constructor(reader: MapReader, ledger: Ledger, terminal: Terminal, palette: Palette, opts: WatchOptions = {}) {
    this.#reader = reader;
    this.#ledger = ledger;
    this.#term = terminal;
    this.#palette = palette;
    this.#opts = { pollMs: opts.pollMs ?? 2_000, escapeMs: opts.escapeMs ?? 50, log: opts.log ?? (() => undefined), setInterval: opts.setInterval ?? ((fn, ms) => setInterval(fn, ms)), clearInterval: opts.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)) };
  }

  /** Draw until the person quits (q or Ctrl-C) or a signal ends it. */
  async run(): Promise<void> {
    const finished = new Promise<void>((resolve) => (this.#done = resolve));
    let timer: unknown = null;
    try {
      this.#term.onEnd(() => this.#quit());
      this.#term.onKey((chunk) => {
        clearTimeout(this.#escape); // more input: a waiting Esc may be the start of a sequence after all
        this.#queue(this.#decoder.feed(chunk));
        if (this.#decoder.waiting) this.#escape = setTimeout(() => this.#queue(this.#decoder.flush()), this.#opts.escapeMs);
      });
      this.#term.onResize(() => {
        this.#select(this.#selected); // a shorter screen keeps the selected row on the page
        this.draw();
      });
      this.#term.start();
      this.#note("watch_start");
      this.#term.write("\x1b[HReading the map…\x1b[J"); // the first read can take a moment
      timer = this.#opts.setInterval(() => void this.refresh(), this.#opts.pollMs);
      void this.refresh(); // not awaited: q works while the first read is still running
      await finished;
    } finally {
      this.#quit();
      if (timer !== null) this.#opts.clearInterval(timer);
      this.#term.stop();
    }
  }

  /** a use noted for the usage log; a log that fails never stops the map */
  #note(tool: string) {
    void Promise.resolve()
      .then(() => this.#opts.log(tool))
      .catch(() => undefined);
  }

  #queue(keys: Key[]) {
    for (const key of keys) this.#keys = this.#keys.then(() => this.key(key)).catch((error) => this.#fail(error));
  }

  #quit() {
    clearTimeout(this.#escape);
    this.#stopped = true;
    this.#seq++; // a record still opening is not drawn
    this.#done?.();
  }

  #fail(error: unknown) {
    this.#notice = `Error: ${String(error).slice(0, 200)}`;
    this.draw();
  }

  /** Read the map again and draw when it changed; a call during a read makes one more read after it. */
  refresh(): Promise<void> {
    if (this.#reading) {
      this.#again = true;
      return this.#reading;
    }
    this.#reading = (async () => {
      do {
        this.#again = false;
        await this.#readOnce();
      } while (this.#again && !this.#stopped);
    })().finally(() => (this.#reading = null));
    return this.#reading;
  }

  async #readOnce(): Promise<void> {
    let changed = false;
    try {
      const answer = await this.#reader.read({ format: "rows", ...(this.#version ? { since: this.#version } : {}) });
      if (this.#stopped) return;
      if (this.#notice) changed = true; // a notice from a failed read goes once a read works
      this.#notice = undefined;
      if (answer.status === "ok") {
        this.#version = answer.version;
        this.#map = { root: answer.root, rows: answer.rows, waiting: answer.waiting };
        this.#reselect();
        changed = true;
      }
    } catch (error) {
      if (this.#stopped) return;
      this.#notice = `Could not read the map: ${String(error).slice(0, 200)}`;
      changed = true;
    }
    if (changed) this.draw();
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
    if (this.#stopped || (!this.#map && !this.#notice)) return;
    const frame = this.#frame();
    this.#offset = frame.offset;
    if (this.#open) this.#open = { ...this.#open, start: frame.from }; // kept within the record, so p works at once
    this.#term.write(`\x1b[H${frame.lines.map((l) => `${l}\x1b[K`).join("\r\n")}\x1b[J`);
  }

  async key(key: Key): Promise<void> {
    if (this.#stopped) return;
    const { room, window, total } = this.#frame();
    switch (key) {
      case "q":
      case "interrupt":
        this.#quit();
        return;
      case "up":
      case "k":
        this.#move(-1);
        break;
      case "down":
      case "j":
        this.#move(1);
        break;
      case "pageup":
      case "pagedown":
        this.#page(key === "pageup" ? -1 : 1, room);
        break;
      case "home":
      case "g":
        this.#select(this.#nearest(this.#rows(), 0, 1));
        break;
      case "end":
      case "G":
        this.#select(this.#nearest(this.#rows(), this.#rows().length - 1, -1));
        break;
      case "f":
        this.#folded = !this.#folded;
        this.#reselect();
        this.#select(this.#selected);
        break;
      case "x":
      case "escape":
        this.#close();
        break;
      case "n":
        if (this.#open) this.#open = { ...this.#open, start: Math.min(this.#open.start + window, Math.max(0, total - window)) };
        break;
      case "p":
        if (this.#open) this.#open = { ...this.#open, start: Math.max(0, this.#open.start - window) };
        break;
      case "enter":
        await this.#choose();
        return;
      default:
        return;
    }
    this.draw();
  }

  /** One screen of map rows up or down; the selection goes to the first row of the new page that opens a record. */
  #page(step: 1 | -1, room: number) {
    const rows = this.#rows();
    const offset = Math.min(Math.max(0, this.#offset + step * room), Math.max(0, rows.length - room));
    if (offset === this.#offset) return this.#select(this.#nearest(rows, step > 0 ? rows.length - 1 : 0, step > 0 ? -1 : 1));
    this.#offset = offset;
    const at = this.#nearest(rows, offset, 1);
    if (at >= offset && at < offset + room) {
      this.#selected = at;
      this.#selectedPoint = pointOf(rows[at]);
    }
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
    if (this.#open && this.#open.ref === ref && this.#open.kind === row.node.refKind) {
      // the open record: its own row closes it; another of its rows only moves the mark (and outdates a slower open)
      if (this.#open.point === point) this.#close();
      else {
        this.#seq++;
        this.#open = { ...this.#open, point };
      }
      this.draw();
      return;
    }
    const seq = ++this.#seq;
    const opening = (async () => {
      try {
        const record = await this.#ledger.show(ref, row.node!.refKind);
        return record ? recordDetailText(record).split("\n") : [`${ref}: no such record any more`];
      } catch (error) {
        return [`Could not open ${ref}: ${String(error).slice(0, 200)}`];
      }
    })();
    // not awaited by the key queue: x, q or another row can come while it opens, and make it stale
    void opening.then((lines) => {
      if (seq !== this.#seq || this.#stopped) return;
      this.#open = { ref, kind: row.node!.refKind, point, lane: row.node!.lane, lines, start: 0 };
      this.#note("watch_open");
      this.#select(this.#selected); // the box takes rows: keep the selected row on the page
      this.draw();
    });
  }
}
