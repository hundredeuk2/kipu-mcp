// The goal map as one terminal screen: the same rows the Claude Code pane draws (lanes, time, the work's name, the
// waiting mark, the label), with what waits for the person on top and an opened record in a framed box. Pure: the
// map and what the person did (folded, page, selected row, opened record) in, lines out — each at most
// `columns - 1` cells, so nothing wraps, and never more lines than the screen has rows. How colour is written is a
// Palette.

import { cellsOf, fitCells, padCells, wrapRows } from "./cells.ts";
import type { MapCell, MapRow, MapWaiting } from "./text.ts";

/** How a frame is coloured: ANSI escapes, or plain text when the output is not a colour terminal. */
export interface Palette {
  lane(lane: number | null, text: string): string;
  /** a work's name on its head row: the lane's colour as the background */
  chip(lane: number | null, text: string): string;
  dim(text: string): string;
  bold(text: string): string;
}

export class PlainPalette implements Palette {
  lane(_lane: number | null, text: string) {
    return text;
  }
  chip(_lane: number | null, text: string) {
    return text;
  }
  dim(text: string) {
    return text;
  }
  bold(text: string) {
    return text;
  }
}

/** The pane's lane colours, as 24-bit colour or the nearest of a 256-colour terminal. */
export class AnsiPalette implements Palette {
  static readonly COLORS = ["#4c8dff", "#e0529c", "#3fb950", "#f0883e", "#a371f7", "#2bb5b5", "#d4a72c"];
  readonly #truecolor: boolean;

  constructor(truecolor: boolean) {
    this.#truecolor = truecolor;
  }

  #fg(lane: number) {
    const hex = AnsiPalette.COLORS[lane % AnsiPalette.COLORS.length]!;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
    if (this.#truecolor) return `38;2;${r};${g};${b}`;
    const step = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.floor((v - 35) / 40));
    return `38;5;${16 + 36 * step(r) + 6 * step(g) + step(b)}`;
  }

  lane(lane: number | null, text: string) {
    return lane === null || !text.trim() ? text : `\x1b[${this.#fg(lane)}m${text}\x1b[0m`;
  }
  chip(lane: number | null, text: string) {
    return lane === null ? `\x1b[7m${text}\x1b[0m` : `\x1b[${this.#fg(lane)};7m${text}\x1b[0m`;
  }
  dim(text: string) {
    return text ? `\x1b[2m${text}\x1b[0m` : text;
  }
  bold(text: string) {
    return text ? `\x1b[1m${text}\x1b[0m` : text;
  }
}

export interface MapScreen {
  root: string;
  rows: MapRow[];
  waiting: MapWaiting[];
}

export interface OpenRecord {
  ref: string;
  kind: "decision" | "work" | undefined;
  /** the row it was opened from */
  point: string;
  lane: number | null;
  lines: string[];
  /** the first screen row of the record shown */
  start: number;
}

export interface FrameState {
  columns: number;
  /** screen rows; Infinity draws every map row (printing once) */
  rows: number;
  folded: boolean;
  /** the first map row shown */
  offset: number;
  /** the selected map row, an index into visibleRows; -1 for none */
  selected: number;
  open: OpenRecord | null;
  /** a line to show under the header (a failed read) */
  notice?: string;
}

export interface Frame {
  lines: string[];
  /** map rows that fit below the header, waiting list and record */
  room: number;
  /** the offset actually used (kept within the rows) */
  offset: number;
  /** screen rows of the opened record one page shows */
  window: number;
  /** the first screen row of the record actually shown (kept within it), and how many it has */
  from: number;
  total: number;
}

/** A connector row that only carries straight lines down: it adds nothing next to another one. */
const isStraight = (row: MapRow) => row.kind === "link" && row.cells.every((c) => c.text === " " || c.text === "│" || c.text === "┆");

/** The rows to draw: folded next-action changes leave out their row, and the straight connector it leaves twice. */
export function visibleRows(rows: MapRow[], folded: boolean): MapRow[] {
  const out: MapRow[] = [];
  for (const row of rows) {
    if (folded && row.node?.kind === "next_changed") continue;
    const last = out[out.length - 1];
    if (isStraight(row) && last && isStraight(last)) continue;
    if (row.kind === "link" && last && isStraight(last)) out.pop();
    out.push(row);
  }
  return out;
}

/** Where a row points: the same row across reads of the map. */
export const pointOf = (row: MapRow | undefined): string => (row?.node ? `${row.node.kind}@${row.node.at ?? ""}@${row.node.work ?? ""}` : "");

const shortTime = (at: string | null) => {
  if (!at) return "           ";
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** The parts after the graph, budgeted in order of what matters: mark, time, the work's name, waiting mark, text. */
export function fitRow(row: MapRow, columns: number, mark: string, name: string) {
  let left = columns - 1 - row.cells.length;
  // two cells for the mark on every row that has room, so a marked row's time stays in line with the others
  const shownMark = left >= 2 ? `${mark || " "} ` : "";
  left -= cellsOf(shownMark);
  const time = row.node && left >= 13 + 4 ? ` ${shortTime(row.node.at)} ` : "";
  left -= cellsOf(time);
  const chip = fitCells(name, Math.max(0, left));
  left -= cellsOf(chip);
  const waiting = row.node?.waiting && left >= 3 ? " ? " : "";
  left -= cellsOf(waiting);
  const text = row.node && left > 1 ? ` ${fitCells(`${row.node.label} · ${row.node.title}`, left - 1)}` : "";
  return { mark: shownMark, time, chip, waiting, text };
}

function runs(cells: MapCell[]) {
  const out: { text: string; lane: number | null }[] = [];
  for (const c of cells) {
    const last = out[out.length - 1];
    const lane = c.text.trim() ? c.lane : null;
    if (last && last.lane === lane) last.text += c.text;
    else out.push({ text: c.text, lane });
  }
  return out;
}

const KEYS = "↑↓ move · Enter open · f fold · PgUp/PgDn page · q quit";

export function renderFrame(map: MapScreen, state: FrameState, palette: Palette): Frame {
  const width = Math.max(1, state.columns - 1); // the last column stays empty: no terminal wraps the line
  const finite = Number.isFinite(state.rows);
  const rows = visibleRows(map.rows, state.folded);
  const hidden = state.folded ? map.rows.filter((r) => r.node?.kind === "next_changed").length : 0;
  const out: string[] = [];

  // the opened record: up to half the screen, in screen rows of the box's inner width
  // a frame needs eight columns; narrower, the record's lines go without it
  const framed = width >= 8;
  const inner = framed ? width - 4 : width;
  const all = state.open ? wrapRows(state.open.lines, inner) : [];
  const window = finite ? Math.max(1, Math.floor((state.rows - 6) / 2) - 3) : all.length;
  const from = state.open ? Math.min(state.open.start, Math.max(0, all.length - window)) : 0;
  const shownLines = all.slice(from, from + window);
  const boxRows = state.open ? shownLines.length + (framed ? 2 : 0) : 0;
  // what waits for the person takes at most a quarter of the screen; the rest is counted on one line
  const waitingCap = finite ? Math.max(1, Math.floor(state.rows / 4)) : map.waiting.length;
  const waitingShown = map.waiting.length > waitingCap ? map.waiting.slice(0, Math.max(0, waitingCap - 1)) : map.waiting;
  const waitingMore = map.waiting.length - waitingShown.length;
  const waitingRows = map.waiting.length ? 1 + waitingShown.length + (waitingMore ? 1 : 0) : 0;
  const fixed = 1 + (state.notice ? 1 : 0) + boxRows + waitingRows + (rows.length === 0 ? 1 : 0);
  const room = finite ? Math.max(1, state.rows - fixed) : rows.length;
  const offset = Math.min(Math.max(0, state.offset), Math.max(0, rows.length - room));
  const page = rows.slice(offset, offset + room);

  const fold = state.folded ? `next actions folded (${hidden})` : "next actions shown";
  const where = rows.length > room ? `rows ${offset + 1}–${offset + page.length} of ${rows.length}` : "";
  const head = [map.root, fold, where].filter(Boolean).join("  ");
  const keys = finite && cellsOf(head) + 4 + cellsOf(KEYS) <= width ? `    ${KEYS}` : "";
  out.push(palette.bold(fitCells(head, width)) + palette.dim(keys));
  if (state.notice) out.push(palette.dim(fitCells(state.notice, width)));

  if (state.open && !framed) for (const line of shownLines) out.push(fitCells(line, width));
  else if (state.open) {
    const o = state.open;
    const controls = [" x close", from > 0 ? "p prev" : "", from + window < all.length ? "n next" : "", all.length > window ? `lines ${from + 1}–${from + shownLines.length} of ${all.length}` : ""].filter(Boolean).join(" · ");
    const label = fitCells(`${controls} `, width - 3);
    out.push(palette.lane(o.lane ?? 0, `╭─${label}${"─".repeat(Math.max(0, width - 3 - cellsOf(label)))}╮`));
    shownLines.forEach((line, i) => {
      const text = padCells(line, inner);
      out.push(`${palette.lane(o.lane ?? 0, "│")} ${from + i === 0 ? palette.bold(text) : text} ${palette.lane(o.lane ?? 0, "│")}`);
    });
    out.push(palette.lane(o.lane ?? 0, `╰${"─".repeat(width - 2)}╯`));
  }

  if (map.waiting.length) {
    out.push(palette.bold(fitCells("Waiting on you", width)));
    for (const w of waitingShown) {
      const chip = fitCells(` ${w.work} `, Math.max(0, width - 2));
      out.push(`${palette.chip(w.lane, chip)}${fitCells(` ${w.ask}`, width - cellsOf(chip))}`);
    }
    if (waitingMore) out.push(palette.dim(fitCells(`(+${waitingMore} more waiting)`, width)));
  }

  if (rows.length === 0) out.push(palette.dim(fitCells("No records in this project yet. They appear here once an agent calls set_work_context.", width)));

  // every lane on this page is named: a work whose head row is elsewhere gets its name on its topmost row here
  const namedHere = new Set(page.flatMap((r) => (r.node?.head && r.node.work ? [r.node.work] : [])));
  const headListed = new Set(rows.flatMap((r) => (r.node?.head && r.node.work ? [r.node.work] : [])));
  page.forEach((row, i) => {
    const node = row.node;
    const index = offset + i;
    const isHead = !!(node?.head && node.work);
    let name = "";
    if (node?.work && node.kind !== "ledger_start") {
      if (isHead) name = ` ${node.work} `;
      else if (!namedHere.has(node.work)) {
        namedHere.add(node.work);
        name = headListed.has(node.work) ? ` ${node.work} ↑` : ` ${node.work} `;
      }
    }
    const isOpen = !!(state.open && node?.ref === state.open.ref && node.refKind === state.open.kind && pointOf(row) === state.open.point);
    const selected = index === state.selected;
    // more lanes than columns: the graph is cut at the screen's edge and nothing follows it
    const cells = row.cells.slice(0, width);
    const parts = fitRow({ ...row, cells }, width + 1, isOpen ? "▸" : selected ? "›" : "", name);
    let line = runs(cells)
      .map((r) => palette.lane(r.lane, r.text))
      .join("");
    line += palette.bold(parts.mark) + palette.dim(parts.time);
    if (parts.chip) line += isHead ? palette.chip(node!.lane, parts.chip) : palette.dim(palette.lane(node!.lane, parts.chip));
    line += palette.bold(parts.waiting);
    line += selected ? palette.bold(parts.text) : node?.kind === "next_changed" ? palette.dim(parts.text) : parts.text;
    out.push(line);
  });

  return { lines: finite ? out.slice(0, Math.max(1, state.rows)) : out, room, offset, window, from, total: all.length };
}
