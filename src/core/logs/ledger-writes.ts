// What a session wrote to this repository's ledger, read back from its log: the works and decisions its successful
// writes named. A log reader hands over each call it sees once the call has succeeded; this object decides whether
// the call was a ledger write, and to which ledger. It errs on the side of "no write": a mark on the wrong lane says
// more than it knows, a missing one only says less.

import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { CLI_NAME, ENV_ROOT } from "../../name.ts";

/** The works and decisions (by id) a session's writes named. */
export interface Wrote {
  works: string[];
  decisions: string[];
}

/** The ledger's writing tools, by MCP tool name (a client adds its own prefix, e.g. mcp__<server>__). */
export const WRITE_TOOLS = ["set_work_context", "record_decision", "supersede_decision"] as const;

/** The CLI's writing commands and the flag that names what they write. */
const CLI_WRITES: ReadonlyArray<{ words: string[]; flag: string; kind: keyof Wrote }> = [
  { words: ["work", "set"], flag: "id", kind: "works" },
  { words: ["decide"], flag: "work", kind: "works" },
  { words: ["supersede"], flag: "old", kind: "decisions" },
];

export class LedgerWrites {
  readonly #cli: string;

  constructor(cliName: string = CLI_NAME) {
    this.#cli = cliName;
  }

  /** A cheap text test: could this log line hold a ledger write (a tool call, or a shell command running the CLI)? */
  mayHold(line: string): boolean {
    return WRITE_TOOLS.some((t) => line.includes(t)) || line.includes(this.#cli) || line.includes("/cli/main.");
  }

  /** Whether a tool name is one of the ledger's writing tools. */
  isWriteTool(name: string): boolean {
    return WRITE_TOOLS.some((t) => name === t || name.endsWith(`__${t}`));
  }

  /**
   * A successful call of a ledger tool. `result` is the tool's answer text: it names the work a set_work_context
   * created without a work_id.
   */
  tool(name: string, args: Record<string, unknown> | undefined, result: string, into: Wrote): void {
    const tool = WRITE_TOOLS.find((t) => name === t || name.endsWith(`__${t}`));
    if (!tool || !args) return;
    if (tool === "supersede_decision") return LedgerWrites.add(into.decisions, args.old_id);
    const id = typeof args.work_id === "string" && args.work_id ? args.work_id : tool === "set_work_context" ? LedgerWrites.createdId(result) : "";
    LedgerWrites.add(into.works, id);
  }

  /**
   * A shell command that ran successfully in `cwd`. Only commands whose program is the CLI count (not text that
   * mentions it), and only when they write to this repository's ledger: run inside it (after any `cd`), with no
   * `--root` or root variable pointing elsewhere. Anything it cannot follow (a `cd $VAR`) is not a write.
   */
  shell(command: string, cwd: string, inRepository: (dir: string) => boolean, output: string, into: Wrote): void {
    let dir: string | null = cwd;
    for (const words of LedgerWrites.segments(command)) {
      if (words[0] === "cd") {
        const to = words[1] ?? "~";
        dir = dir === null || to.includes("$") ? null : to === "~" || to.startsWith("~/") ? join(homedir(), to.slice(1)) : isAbsolute(to) ? to : resolve(dir, to);
        continue;
      }
      let i = 0;
      let foreignRoot = false;
      for (; i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!); i++) if (words[i]!.startsWith(`${ENV_ROOT}=`)) foreignRoot = true;
      const argv = words.slice(i);
      const rest = this.cliArgs(argv);
      if (!rest || foreignRoot || dir === null || !inRepository(dir)) continue;
      if (rest.some((w) => w === "--root" || w.startsWith("--root="))) continue;
      const write = CLI_WRITES.find((c) => c.words.every((w, k) => rest[k] === w));
      if (!write) continue;
      const flags = rest.slice(write.words.length);
      const id = LedgerWrites.flag(flags, write.flag) ?? (write.flag === "id" ? LedgerWrites.createdId(output) : undefined);
      LedgerWrites.add(into[write.kind], id);
    }
  }

  /** The CLI's own arguments when `argv` runs the CLI (`<cli> …`, `node …/cli/main.js …`, `…/cli/main.js …`), else null. */
  private cliArgs(argv: string[]): string[] | null {
    const entry = (w: string | undefined) => !!w && /\/cli\/main\.[jt]s$/.test(w);
    if (argv[0] && basename(argv[0]) === this.#cli) return argv.slice(1);
    if (argv[0] && basename(argv[0]) === "node" && entry(argv[1])) return argv.slice(2);
    if (entry(argv[0])) return argv.slice(1);
    return null;
  }

  private static add(list: string[], id: unknown): void {
    if (typeof id === "string" && id && !list.includes(id)) list.push(id);
  }

  /** `--name value` or `--name=value`, as whole words (a quoted value of another flag never matches). */
  private static flag(words: string[], name: string): string | undefined {
    for (let k = 0; k < words.length; k++) {
      if (words[k] === `--${name}`) return words[k + 1];
      if (words[k]!.startsWith(`--${name}=`)) return words[k]!.slice(name.length + 3);
    }
    return undefined;
  }

  /** The id a creating write reports: the CLI's "created: <id>" line, or the MCP answer's work.id. */
  private static createdId(text: string): string | undefined {
    const line = /^(?:created|updated): (\S+)/m.exec(text);
    if (line) return line[1];
    try {
      const work = (JSON.parse(text) as { work?: { id?: unknown } }).work;
      return typeof work?.id === "string" ? work.id : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * A command line as its simple commands (split at `&&`, `||`, `;`, `|` and line ends outside quotes), each as
   * words with quotes removed. Backslash line continuations join lines. Not a shell: it only has to find the CLI.
   */
  static segments(command: string): string[][] {
    const out: string[][] = [];
    let words: string[] = [];
    let word = "";
    let inWord = false;
    let quote: '"' | "'" | null = null;
    const text = command.replace(/\\\r?\n/g, " ");
    const endWord = () => {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    };
    const endSegment = () => {
      endWord();
      if (words.length) out.push(words);
      words = [];
    };
    for (let k = 0; k < text.length; k++) {
      const ch = text[k]!;
      if (quote) {
        if (ch === quote) quote = null;
        else if (ch === "\\" && quote === '"' && k + 1 < text.length) word += text[++k];
        else word += ch;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        inWord = true;
      } else if (ch === "\\" && k + 1 < text.length) {
        word += text[++k];
        inWord = true;
      } else if (ch === " " || ch === "\t") endWord();
      else if (ch === "\n" || ch === ";" || ch === "|" || (ch === "&" && text[k + 1] === "&")) {
        if ((ch === "&" || ch === "|") && text[k + 1] === ch) k++;
        endSegment();
      } else {
        word += ch;
        inWord = true;
      }
    }
    endSegment();
    return out;
  }
}
