// One record in full as readable lines: what `show` prints and what the terminal map opens on Enter.

import type { RecordDetailResult } from "../core/index.ts";

/** A decision (choice, reason, who decided, evidence, its chain) or a work (state, decisions in force, history). */
export function recordDetailText(r: RecordDetailResult): string {
  const lines: string[] = [];
  const add = (label: string, value: string) => value && lines.push(`${label.padEnd(13)}${value}`);
  if (r.kind === "decision") {
    lines.push(`${r.id} · decision ${r.status} · ${r.work}`);
    add("choice", r.choice);
    add("reason", r.reason);
    add("changed for", r.change_reason);
    add("alternatives", r.alternatives.join(" · "));
    add("files", r.refs.join(" · "));
    add("decided by", `${r.provenance} (${r.client}, ${r.created_at})`);
    for (const e of r.evidence) add("evidence", `${e.client}${e.session ? ` ${e.session}` : ""}${e.message ? ` / ${e.message}` : ""}${e.quote ? ` — "${e.quote}"` : ""}`);
    if (r.chain.length > 1) add("chain", `${r.chain_omitted.before ? `(${r.chain_omitted.before} older)  →  ` : ""}${r.chain.map((c) => `${c.id === r.id ? "▸ " : ""}${c.choice} (${c.id}, ${c.status})`).join("  →  ")}${r.chain_omitted.after ? `  →  (${r.chain_omitted.after} newer)` : ""}`);
  } else {
    lines.push(`${r.id} · work ${r.status}`);
    add("purpose", r.purpose);
    add("next", r.next_action);
    add("waiting", r.waiting_on_user);
    add("goal", r.parent);
    add("replaced by", r.replaced_by);
    add("since", `${r.created_at} · updated ${r.updated_at}`);
    for (const d of r.decisions) add("decision", `${d.id} [${d.provenance}] ${d.choice}`);
    if (r.decisions_omitted) lines.push(`(${r.decisions_omitted} older decision(s) in force not shown)`);
    if (r.history_omitted) lines.push(`(${r.history_omitted} older change(s) not shown)`);
    for (const h of r.history) add(h.at.slice(5, 16).replace("T", " "), `${h.field}: ${h.from || "∅"} → ${h.to || "∅"}${h.reason ? ` — ${h.reason}` : ""}`);
  }
  return lines.join("\n");
}
