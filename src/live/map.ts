// The goal map for a host that shows it beside the product (the live window, an Orca sidebar panel, a pane beside
// the Claude chat): "the map of this project, unless it has not changed since the version I already show". Every
// host asks this one question, by HTTP (the live server) or by running the CLI (`map`), and only draws the answer:
// HTML for hosts with a web view, terminal rows for hosts without one.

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

export type MapAnswer =
  | { status: "unchanged"; version: string }
  | { status: "ok"; version: string; format: "html"; html: string }
  | { status: "ok"; version: string; format: "rows"; root: string; lanes: number; rows: MapRow[]; waiting: MapWaiting[] };

/** Ledger files that change when a record is written: a cheap version to poll instead of rebuilding the graph. */
export async function ledgerVersion(root: string): Promise<string> {
  const parts: string[] = [];
  for (const sub of ["work", "decisions"]) {
    const dir = join(root, STORE_DIR, sub);
    for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
      const s = await stat(join(dir, name)).catch(() => null);
      if (s) parts.push(`${sub}/${name}:${s.mtimeMs}:${s.size}`);
    }
  }
  return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
}

export interface ReadMapOptions {
  format: MapFormat;
  /** the version the host already shows: an unchanged ledger is not read again */
  since?: string;
  /** tests: a Ledger with synthetic log folders */
  ledger?: Ledger;
}

export async function readMap(root: string, opts: ReadMapOptions): Promise<MapAnswer> {
  // the version first: a record written while the map is read makes the next poll read it again
  const version = await ledgerVersion(root);
  if (opts.since === version) return { status: "unchanged", version };
  const ledger = opts.ledger ?? new Ledger(root);
  if (opts.format === "html") return { status: "ok", version, format: "html", html: renderGoalMap(await ledger.goalGraph()) };
  // rows are for a glance beside the chat: no git log for commit gaps, so a poll stays fast
  const graph = parseGraph(await ledger.goalGraph({ activity: false }));
  return { status: "ok", version, format: "rows", root: graph.root, ...textGraph(layoutGoalMap(graph), graph) };
}
