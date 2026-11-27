// The command line as flags and positionals: `--name value`, `--name=value`, boolean flags, and `--` to stop.

import type { EvidenceInput } from "../core/index.ts";

export class UsageError extends Error {}

const BOOLEAN_FLAGS = new Set(["json", "all", "fix", "help", "no-open", "top-level", "no-activity", "snapshot", "serve"]);

export class CliArgs {
  readonly positionals: string[];
  readonly #flags: Map<string, string[]>;

  private constructor(positionals: string[], flags: Map<string, string[]>) {
    this.positionals = positionals;
    this.#flags = flags;
  }

  static parse(argv: string[]): CliArgs {
    const positionals: string[] = [];
    const flags = new Map<string, string[]>();
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === "--") {
        positionals.push(...argv.slice(i + 1));
        break;
      }
      if (a.startsWith("--")) {
        const eq = a.indexOf("=");
        const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
        let value: string;
        if (eq !== -1) value = a.slice(eq + 1);
        else if (BOOLEAN_FLAGS.has(name)) value = "true";
        else {
          const next = argv[i + 1];
          if (next === undefined) throw new UsageError(`--${name} needs a value`);
          value = next;
          i++;
        }
        flags.set(name, [...(flags.get(name) ?? []), value]);
      } else positionals.push(a);
    }
    return new CliArgs(positionals, flags);
  }

  get command(): string | undefined {
    return this.positionals[0];
  }
  get sub(): string | undefined {
    return this.positionals[1];
  }

  /** the last value of a flag */
  one(name: string): string | undefined {
    return this.#flags.get(name)?.at(-1);
  }
  /** every value of a repeated flag */
  many(name: string): string[] | undefined {
    return this.#flags.get(name);
  }
  has(name: string): boolean {
    return this.#flags.has(name);
  }

  /** Decision evidence given with --evidence-client/--session/--message/--quote and --manual-quote. */
  evidence(): EvidenceInput[] | undefined {
    const out: EvidenceInput[] = [];
    const client = this.one("evidence-client");
    if (client) {
      const ev: EvidenceInput = { client };
      const session = this.one("session");
      const message = this.one("message");
      const quote = this.one("quote");
      if (session) ev.session = session;
      if (message) ev.message = message;
      if (quote) ev.quote = quote;
      out.push(ev);
    }
    for (const quote of this.many("manual-quote") ?? []) out.push({ client: "manual", quote });
    return out.length ? out : undefined;
  }

  /** an object without its undefined fields */
  static compact<T extends Record<string, unknown>>(obj: T): T {
    return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
  }
}
