// Local usage log for the two-week measurement (docs/measure.md). Gitignored, one JSON line per call.
// Only the tool name, time, client, result count and ok flag — never record content.

import { appendFile, readFile } from "node:fs/promises";

export interface UsageEntry {
  tool: string;
  at: string;
  client: string;
  count: number;
  ok: boolean;
  /** "dev" marks development and test runs, left out of the two-week summary */
  purpose?: "dev";
}

export async function appendUsage(file: string, entry: UsageEntry): Promise<void> {
  const clean: UsageEntry = { tool: entry.tool, at: entry.at, client: entry.client, count: entry.count, ok: entry.ok, ...(entry.purpose === "dev" ? { purpose: "dev" as const } : {}) };
  await appendFile(file, `${JSON.stringify(clean)}\n`, "utf8");
}

export async function readUsage(file: string): Promise<UsageEntry[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return [];
  }
  const out: UsageEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as Partial<UsageEntry>;
      if (typeof e.tool === "string" && typeof e.at === "string") {
        out.push({ tool: e.tool, at: e.at, client: String(e.client ?? ""), count: Number(e.count ?? 0), ok: e.ok !== false, ...(e.purpose === "dev" ? { purpose: "dev" as const } : {}) });
      }
    } catch {
      // a torn line from a crash; skip it
    }
  }
  return out;
}

export interface UsageStats {
  total: number;
  first: string;
  last: string;
  distinct_days: number;
  by_tool: Record<string, { calls: number; failed: number; empty: number; days: number; by_client: Record<string, number> }>;
  by_day: Record<string, number>;
  by_client: Record<string, number>;
  /** development and test runs (purpose dev), not counted above */
  dev_excluded: number;
}

export function summarizeUsage(all: UsageEntry[]): UsageStats {
  const entries = all.filter((e) => e.purpose !== "dev");
  const stats: UsageStats = { total: entries.length, first: "", last: "", distinct_days: 0, by_tool: {}, by_day: {}, by_client: {}, dev_excluded: all.length - entries.length };
  const toolDays = new Map<string, Set<string>>();
  for (const e of entries) {
    const day = e.at.slice(0, 10);
    if (!stats.first || e.at < stats.first) stats.first = e.at;
    if (!stats.last || e.at > stats.last) stats.last = e.at;
    stats.by_day[day] = (stats.by_day[day] ?? 0) + 1;
    stats.by_client[e.client] = (stats.by_client[e.client] ?? 0) + 1;
    const t = (stats.by_tool[e.tool] ??= { calls: 0, failed: 0, empty: 0, days: 0, by_client: {} });
    t.calls++;
    if (!e.ok) t.failed++;
    else if (e.count === 0) t.empty++;
    t.by_client[e.client] = (t.by_client[e.client] ?? 0) + 1;
    const days = toolDays.get(e.tool) ?? new Set<string>();
    days.add(day);
    toolDays.set(e.tool, days);
  }
  for (const [tool, days] of toolDays) stats.by_tool[tool]!.days = days.size;
  stats.distinct_days = Object.keys(stats.by_day).length;
  return stats;
}
