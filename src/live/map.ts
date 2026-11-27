// The goal map for a host that shows it beside the product (the live window, an Orca sidebar panel, a pane beside
// the Claude chat): "the map of this project, unless it has not changed since the version I already show". Every
// host asks this one question, by HTTP (the live server) or by running the CLI (`map`), and only draws the answer.
// How it is drawn is a MapRenderer: the map page for hosts with a web view, terminal rows for hosts without one.

import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { Ledger } from "../core/ledger.ts";
import { STORE_DIR } from "../name.ts";
import { layoutGoalMap } from "../view/layout.ts";
import { parseGraph } from "../view/model.ts";
import { renderGoalMap } from "../view/render.ts";
import { type MapRow, type MapWaiting, textGraph } from "../view/text.ts";

export const MAP_FORMATS = ["html", "rows"] as const;
export type MapFormat = (typeof MAP_FORMATS)[number];

export type HtmlMap = { format: "html"; html: string };
export type RowsMap = { format: "rows"; root: string; lanes: number; rows: MapRow[]; waiting: MapWaiting[] };

export type MapAnswer = { status: "unchanged"; version: string } | ({ status: "ok"; version: string } & (HtmlMap | RowsMap));

/** One way to draw the map from the ledger. */
export interface MapRenderer<T extends HtmlMap | RowsMap = HtmlMap | RowsMap> {
  readonly format: MapFormat;
  render(ledger: Ledger): Promise<T>;
}

export class HtmlMapRenderer implements MapRenderer<HtmlMap> {
  readonly format = "html" as const;

  async render(ledger: Ledger): Promise<HtmlMap> {
    return { format: "html", html: renderGoalMap(await ledger.goalGraph()) };
  }
}

export class RowsMapRenderer implements MapRenderer<RowsMap> {
  readonly format = "rows" as const;

  // rows are for a glance beside the chat: no git log for commit gaps, so a poll stays fast
  async render(ledger: Ledger): Promise<RowsMap> {
    const graph = parseGraph(await ledger.goalGraph({ activity: false }));
    return { format: "rows", root: graph.root, ...textGraph(layoutGoalMap(graph), graph) };
  }
}

export interface ReadMapOptions {
  format: MapFormat;
  /** the version the host already shows: an unchanged ledger is not read again */
  since?: string;
}

export class MapReader {
  readonly #root: string;
  readonly #ledger: Ledger;
  readonly #renderers: Map<MapFormat, MapRenderer>;

  constructor(root: string, ledger: Ledger = new Ledger(root), renderers: readonly MapRenderer[] = [new HtmlMapRenderer(), new RowsMapRenderer()]) {
    this.#root = root;
    this.#ledger = ledger;
    this.#renderers = new Map(renderers.map((r) => [r.format, r]));
  }

  /** Ledger files that change when a record is written: a cheap version to poll instead of rebuilding the graph. */
  async version(): Promise<string> {
    const parts: string[] = [];
    for (const sub of ["work", "decisions"]) {
      const dir = join(this.#root, STORE_DIR, sub);
      for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
        const s = await stat(join(dir, name)).catch(() => null);
        if (s) parts.push(`${sub}/${name}:${s.mtimeMs}:${s.size}`);
      }
    }
    return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
  }

  async read(opts: ReadMapOptions): Promise<MapAnswer> {
    // the version first: a record written while the map is read makes the next poll read it again
    const version = await this.version();
    if (opts.since === version) return { status: "unchanged", version };
    const renderer = this.#renderers.get(opts.format);
    if (!renderer) throw new Error(`no renderer for ${opts.format}`);
    return { status: "ok", version, ...(await renderer.render(this.#ledger)) };
  }
}
