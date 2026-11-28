// What a session wrote to this repository's ledger, read back from its log: the works and decisions its successful
// writes named. A log reader hands over each call it sees once the call has succeeded; this object decides whether
// the call was a ledger write, and to which ledger. It errs on the side of "no write": a mark on the wrong lane says
// more than it knows, a missing one only says less. So a shell command is read only when it is a plain `&&` chain
// of simple commands, where the whole command succeeding means every part of it ran and succeeded.

import { basename, isAbsolute, resolve } from "node:path";
import { CLI_NAME, ENV_ROOT } from "../../name.ts";
import { CLI_BOOLEAN_FLAGS } from "../cli-flags.ts";

/** The works and decisions (by id) a session's writes named. */
export interface Wrote {
  works: string[];
  decisions: string[];
}

/** The ledger's writing tools, by MCP tool name (a client adds its own prefix, e.g. mcp__<server>__). */
export const WRITE_TOOLS = ["set_work_context", "record_decision", "supersede_decision"] as const;

/** `NAME=value` before a command: the environment of that one command */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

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
   * A shell command that ran successfully in `cwd`. It is read only as a plain `&&` chain (see segments) whose every
   * command is either a plain `cd <dir>` or the CLI itself (with `NAME=value` prefixes): any other command could change
   * what follows (`builtin cd`, `export`, …), so a chain holding one says nothing. A CLI write counts when it ran inside
   * this repository (following the `cd`s), named no other ledger (`--root`, a root variable) and was not a `--help`.
   * A generated id is read from the output only when the chain ran the CLI once, so the output is that call's.
   */
  shell(command: string, cwd: string, inRepository: (dir: string) => boolean, output: string, into: Wrote): void {
    const chain = LedgerWrites.segments(command);
    if (!chain) return;
    const calls: Array<{ dir: string; rest: string[] }> = [];
    let dir = cwd;
    for (const words of chain) {
      if (words[0] === "cd") {
        // one plain directory: not an option (cd -P goes home), not the shell's home (~ or none: its HOME, not ours), and
        // absolute or ./ ../ relative, since a bare name is looked up in CDPATH first
        const to = words[1];
        const plain = !!to && (isAbsolute(to) || to === "." || to === ".." || to.startsWith("./") || to.startsWith("../"));
        if (words.length !== 2 || !plain) return;
        dir = isAbsolute(to) ? to : resolve(dir, to);
        continue;
      }
      let i = 0;
      for (; i < words.length && ASSIGNMENT.test(words[i]!); i++) if (words[i]!.startsWith(`${ENV_ROOT}=`)) return;
      const rest = this.cliArgs(words.slice(i));
      if (!rest) return; // a command it does not know: what follows cannot be followed
      calls.push({ dir, rest });
    }
    for (const { dir: at, rest } of calls) {
      if (!inRepository(at)) continue;
      const write = CLI_WRITES.find((c) => c.words.every((w, k) => rest[k] === w));
      if (!write) continue;
      const flags = LedgerWrites.options(rest.slice(write.words.length));
      if (!flags || flags.has("root") || flags.has("help")) continue; // another ledger, or only the usage text
      const id = flags.get(write.flag) ?? (write.flag === "id" && calls.length === 1 ? LedgerWrites.createdId(output) : undefined);
      if (id) LedgerWrites.add(into[write.kind], id);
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

  /**
   * The CLI's options as it parses them (cli/args.ts): `--name value` takes the next word, `--name=value` its own,
   * a boolean flag nothing, and `--` ends them. Null when a value is missing.
   */
  private static options(words: string[]): Map<string, string> | null {
    const out = new Map<string, string>();
    for (let k = 0; k < words.length; k++) {
      const w = words[k]!;
      if (w === "--") break;
      if (!w.startsWith("--")) continue;
      const eq = w.indexOf("=");
      if (eq > 0) out.set(w.slice(2, eq), w.slice(eq + 1));
      else if (CLI_BOOLEAN_FLAGS.has(w.slice(2))) out.set(w.slice(2), "");
      else if (k + 1 < words.length) out.set(w.slice(2), words[++k]!);
      else return null;
    }
    return out;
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
   * A command line as the simple commands of a plain `&&` chain, each as words with quotes removed (backslash line
   * continuations joined), or null for anything else: `;`, `||`, `|`, `&`, a line break, a heredoc or redirect,
   * `(`, `)`, `{`, `}`, a comment, any expansion (`$` outside single quotes, a glob `*` `?` `[`) since its words are
   * not known until the shell runs, a backslash inside double quotes, or an unclosed quote. Only in a plain `&&` chain does the
   * whole command succeeding mean that every part ran and succeeded. Not a shell: it only has to find the CLI.
   */
  static segments(command: string): string[][] | null {
    const out: string[][] = [];
    let words: string[] = [];
    let word = "";
    let inWord = false;
    let quote: '"' | "'" | null = null;
    const text = command.replace(/\\\r?\n/g, " ").trim();
    const endWord = () => {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    };
    for (let k = 0; k < text.length; k++) {
      const ch = text[k]!;
      if (quote) {
        if (ch === quote) quote = null;
        else if (quote === '"' && (ch === "`" || ch === "$")) return null; // expanded inside double quotes
        else if (ch === "\\" && quote === '"') return null; // the shell keeps or drops it depending on the next character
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
      else if (ch === "&" && text[k + 1] === "&") {
        k++;
        endWord();
        if (!words.length) return null;
        out.push(words);
        words = [];
      } else if (";|&\n\r<>(){}`$*?[".includes(ch) || (ch === "#" && !inWord)) return null;
      else {
        word += ch;
        inWord = true;
      }
    }
    if (quote) return null;
    endWord();
    if (!words.length) return null;
    out.push(words);
    return out;
  }
}
