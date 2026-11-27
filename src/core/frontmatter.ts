// A small YAML subset for record frontmatter, so the package needs no YAML dependency.
// Supported: `key: scalar`, `key: []`, a list of scalars, and a list of flat maps of scalars.
// Every value is a string. Anything else is a FormatError and the file is skipped with a warning.

export type FmMap = Record<string, string>;
export type FmValue = string | string[] | FmMap[];
export type Frontmatter = Record<string, FmValue>;

export class FormatError extends Error {}

const KEY = /^[a-z_][a-z0-9_]*$/;

export function parseDocument(text: string): { fm: Frontmatter; body: string } {
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (!src.startsWith("---\n")) throw new FormatError("missing frontmatter (file must start with ---)");
  const end = src.indexOf("\n---", 3);
  if (end === -1) throw new FormatError("frontmatter is not closed with ---");
  const after = src.slice(end + 4);
  if (after !== "" && !after.startsWith("\n")) throw new FormatError("frontmatter closing line must be exactly ---");
  const fm = parseFrontmatter(src.slice(4, end + 1));
  return { fm, body: after.replace(/^\n+/, "") };
}

function parseFrontmatter(block: string): Frontmatter {
  const lines = block.split("\n");
  const fm: Frontmatter = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    i++;
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (/^\s/.test(line)) throw new FormatError(`unexpected indented line: ${clip(line)}`);
    const colon = line.indexOf(":");
    if (colon === -1) throw new FormatError(`expected "key: value": ${clip(line)}`);
    const key = line.slice(0, colon).trim();
    if (!KEY.test(key)) throw new FormatError(`bad key: ${clip(key)}`);
    if (key in fm) throw new FormatError(`duplicate key: ${key}`);
    const rest = line.slice(colon + 1).trim();
    if (rest === "[]") {
      fm[key] = [];
      continue;
    }
    if (rest !== "") {
      fm[key] = parseScalar(rest);
      continue;
    }
    // block list (or an empty value)
    const items: Array<string | FmMap> = [];
    let current: FmMap | null = null;
    while (i < lines.length) {
      const l = lines[i]!;
      if (l.trim() === "") {
        i++;
        continue;
      }
      if (!/^\s/.test(l)) break;
      i++;
      const item = /^ {2}- ?(.*)$/.exec(l);
      if (item) {
        const content = item[1]!.trim();
        const pair = splitPair(content);
        if (pair) {
          current = { [pair[0]]: parseScalar(pair[1]) };
          items.push(current);
        } else {
          current = null;
          items.push(parseScalar(content));
        }
        continue;
      }
      const cont = /^ {4}(.*)$/.exec(l);
      if (cont && current) {
        const pair = splitPair(cont[1]!.trim());
        if (!pair) throw new FormatError(`expected "key: value" in list item: ${clip(l)}`);
        if (pair[0] in current) throw new FormatError(`duplicate key in list item: ${pair[0]}`);
        current[pair[0]] = parseScalar(pair[1]);
        continue;
      }
      throw new FormatError(`unexpected line in list "${key}": ${clip(l)}`);
    }
    if (items.length === 0) fm[key] = "";
    else if (items.every((x) => typeof x === "string")) fm[key] = items as string[];
    else if (items.every((x) => typeof x !== "string")) fm[key] = items as FmMap[];
    else throw new FormatError(`list "${key}" mixes plain items and key/value items`);
  }
  return fm;
}

function splitPair(s: string): [string, string] | null {
  const m = /^([a-z_][a-z0-9_]*):(?:\s+(.*))?$/.exec(s);
  return m ? [m[1]!, (m[2] ?? "").trim()] : null;
}

function parseScalar(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"')) {
    try {
      const v: unknown = JSON.parse(s);
      if (typeof v === "string") return v;
    } catch {
      // fall through
    }
    throw new FormatError(`bad double-quoted string: ${clip(s)}`);
  }
  if (s.startsWith("'")) {
    if (s.length < 2 || !s.endsWith("'")) throw new FormatError(`bad single-quoted string: ${clip(s)}`);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  const plain = s.replace(/\s+#.*$/, "").trim();
  if (plain === "~" || plain === "null") return "";
  if (/^[[{&*!|>%@`]/.test(plain)) throw new FormatError(`unsupported YAML value (quote it): ${clip(plain)}`);
  return plain;
}

function clip(s: string): string {
  return s.length > 60 ? `${s.slice(0, 60)}…` : s;
}

// ── writing ──

const PLAIN = /^[\p{L}\p{N}_./][\p{L}\p{N}\p{Zs}_./+,()'-]*$/u;

export function formatScalar(v: string): string {
  if (v === "") return '""';
  if (PLAIN.test(v) && !/\s$/.test(v) && !["null", "~", "true", "false"].includes(v) && !/\s#/.test(v)) return v;
  return JSON.stringify(v);
}

export function formatDocument(fm: Frontmatter, body: string): string {
  const out: string[] = ["---"];
  for (const [key, value] of Object.entries(fm)) {
    if (!KEY.test(key)) throw new Error(`bad key ${key}`);
    if (typeof value === "string") {
      out.push(`${key}: ${formatScalar(value)}`);
    } else if (value.length === 0) {
      out.push(`${key}: []`);
    } else {
      out.push(`${key}:`);
      for (const item of value) {
        if (typeof item === "string") {
          out.push(`  - ${formatScalar(item)}`);
          continue;
        }
        const entries = Object.entries(item);
        entries.forEach(([k, v], idx) => out.push(`${idx === 0 ? "  - " : "    "}${k}: ${formatScalar(v)}`));
      }
    }
  }
  out.push("---");
  const text = body.trim();
  return `${out.join("\n")}\n${text === "" ? "" : `\n${text}\n`}`;
}
