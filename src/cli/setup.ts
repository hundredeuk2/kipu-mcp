// `init`: set a repository up so agents use the ledger without being reminded each time. Each SetupStep owns one
// file: it reads what is there, says what it would change, and changes only that — never another part of the file,
// never a file it cannot read safely. Running it again changes nothing.

import { accessSync, constants, existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { CLI_NAME, PACKAGE_NAME, PRODUCT_NAME } from "../name.ts";

/** The block that tells an agent how to keep the ledger (also examples/AGENTS-snippet.md, kept equal by a test). */
export const AGENT_INSTRUCTIONS = `## Work-context ledger (${PRODUCT_NAME})
- At the start of a task, call \`resume_context\` (or read what the session-start hook printed).
- Keep the work item current with \`set_work_context\`: purpose, status (with a reason when it changes), next action.
- When the user lists several things to do, record each right away as its own work item (\`set_work_context\` with \`parent\`), so none is forgotten.
- When an important choice is made, call \`record_decision\`; when one changes, call \`supersede_decision\` with the reason.
- Use \`decided_by: "user"\` only for choices the user stated, with evidence from \`find_evidence\`. Otherwise use \`"agent"\`.
- Before changing something a decision covers, check \`search_records\` (by path or words).
`;

/** What one step would do to its file. */
export interface SetupChange {
  path: string;
  action: "create" | "update" | "unchanged";
  /** the file's new content; absent when unchanged */
  content?: string;
  /** one line for the person */
  note: string;
  /** the hooks were left to the enabled plugin */
  plugin?: boolean;
  /** where to write when the file is outside the repository's folder (git's own info/exclude) */
  absolute?: string;
}

export abstract class SetupStep {
  protected readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** What this step would change, without changing anything. Throws a SetupError when the file cannot be read safely. */
  abstract plan(): SetupChange;

  /**
   * The file's text, or null when it does not exist. A link on the way (the file or a folder above it) that leads
   * out of the repository, or to nothing, is refused: setting the repository up never writes anywhere else.
   */
  protected read(rel: string): string | null {
    const root = realpathSync(this.root);
    let at = this.root;
    for (const part of rel.split(/[\\/]/)) {
      at = join(at, part);
      let link: boolean;
      try {
        link = lstatSync(at).isSymbolicLink();
      } catch {
        break; // missing from here on: it will be created inside the repository
      }
      if (!link) continue;
      let target: string;
      try {
        target = realpathSync(at);
      } catch {
        throw new SetupError(`${rel}: ${relative(this.root, at)} is a link to nothing; remove it or point it inside the repository`);
      }
      const inside = relative(root, target);
      if (inside.startsWith(`..${sep}`) || inside === ".." || inside.startsWith(sep) || /^[A-Za-z]:/.test(inside)) throw new SetupError(`${rel}: ${relative(this.root, at)} links outside the repository (${target}); init only writes inside it`);
    }
    const path = join(this.root, rel);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  }
}

export class SetupError extends Error {}

/** The agent instructions in CLAUDE.md (Claude Code) or AGENTS.md (Codex), appended once. */
export class InstructionsStep extends SetupStep {
  readonly #file: string;

  constructor(root: string, file: "CLAUDE.md" | "AGENTS.md") {
    super(root);
    this.#file = file;
  }

  plan(): SetupChange {
    const now = this.read(this.#file);
    const heading = AGENT_INSTRUCTIONS.split("\n")[0]!;
    if (now !== null && now.includes(heading)) return { path: this.#file, action: "unchanged", note: "instructions already there" };
    if (now === null) return { path: this.#file, action: "create", content: AGENT_INSTRUCTIONS, note: "agent instructions" };
    const eol = now.includes("\r\n") ? "\r\n" : "\n"; // a CRLF file stays CRLF
    const sep = now.endsWith(eol + eol) ? "" : now.endsWith(eol) ? eol : eol + eol;
    return { path: this.#file, action: "update", content: `${now}${sep}${AGENT_INSTRUCTIONS.replaceAll("\n", eol)}`, note: "agent instructions appended" };
  }
}

type HookEntry = { matcher?: string; hooks?: Array<{ type?: string; command?: string }> };
type HookFile = { hooks?: Record<string, HookEntry[]> } & Record<string, unknown>;

/**
 * The session-start and Stop hooks in a JSON hook file, the shape Claude Code settings and Codex hooks.json share.
 * The session-start hook runs at startup and again after a compaction, when the summary matters most. Other keys
 * and hooks in the file stay as they are; a hook already running the command is not added twice, and one this command
 * wrote through npx becomes the installed command once it is installed.
 */
export class HooksStep extends SetupStep {
  readonly #file: string;
  readonly #cli: string;
  readonly #label: string;

  readonly #also: string[];

  readonly #events: ReadonlyArray<readonly ["SessionStart" | "Stop", string]>;

  /**
   * `also`: other hook files of the same client whose hooks count as already there (read only);
   * `withStop`: the Stop hook too (it checks commits that name a work with the work trailer)
   */
  constructor(root: string, file: string, cli: string, label: string, also: string[] = [], withStop = false) {
    super(root);
    this.#file = file;
    this.#cli = cli;
    this.#label = label;
    this.#also = also;
    this.#events = withStop ? [["SessionStart", "session-start"], ["Stop", "stop"]] : [["SessionStart", "session-start"]];
  }

  /** The hooks another file of the client has for an event; nothing when it is missing or unreadable. */
  #elsewhere(event: string): HookEntry[] {
    return this.#also.flatMap((rel) => {
      try {
        const list = (JSON.parse(readFileSync(join(this.root, rel), "utf8")) as HookFile).hooks?.[event];
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    });
  }

  plan(): SetupChange {
    const now = this.read(this.#file);
    let data: HookFile = {};
    if (now !== null && now.trim()) {
      try {
        const parsed: unknown = JSON.parse(now);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        data = parsed as HookFile;
      } catch (error) {
        throw new SetupError(`${this.#file} is not valid JSON (${(error as Error).message}); fix it, then run init again`);
      }
    }
    if (data.hooks !== undefined && (typeof data.hooks !== "object" || data.hooks === null || Array.isArray(data.hooks))) throw new SetupError(`${this.#file}: "hooks" is not an object; fix it, then run init again`);
    const hooks: Record<string, HookEntry[]> = { ...(data.hooks ?? {}) };
    const added: string[] = [];
    const upgraded: string[] = [];
    const wanted = new Set(this.#events.map(([event]) => event));
    // both events are looked at: a hook this command wrote is switched to the form that runs here even when it is not
    // asked for again (a Stop hook from an earlier init), but only the asked-for events are added
    for (const [event, sub] of [["SessionStart", "session-start"], ["Stop", "stop"]] as const) {
      if (!wanted.has(event) && hooks[event] === undefined) continue;
      if (hooks[event] !== undefined && !Array.isArray(hooks[event])) {
        if (!wanted.has(event)) continue;
        throw new SetupError(`${this.#file}: "hooks.${event}" is not a list; fix it, then run init again`);
      }
      const list = hooks[event] ?? [];
      if (list.some((e) => !e || typeof e !== "object" || Array.isArray(e) || (e.hooks !== undefined && !Array.isArray(e.hooks)))) {
        if (!wanted.has(event)) continue;
        throw new SetupError(`${this.#file}: an entry in "hooks.${event}" is not an object with a "hooks" list; fix it, then run init again`);
      }
      const mine = `${this.#cli} hook ${sub}`;
      // the two forms this command writes: whichever is not the one that runs here is switched to it — the npx form
      // once the CLI is installed, the bare name when it is not (an init through npx before 0.2.2 wrote that)
      const other = this.#cli === HooksStep.NPX ? `${CLI_NAME} hook ${sub}` : `${HooksStep.NPX} hook ${sub}`;
      let entries = list;
      if (list.some((e) => e.hooks?.some((h) => h?.command === other))) {
        entries = list.map((e) => (e.hooks?.some((h) => h?.command === other) ? { ...e, hooks: e.hooks.map((h) => (h?.command === other ? { ...h, command: mine } : h)) } : e));
        hooks[event] = entries;
        upgraded.push(event);
      }
      if (!wanted.has(event)) continue;
      if (HooksStep.covers([...entries, ...this.#elsewhere(event)], event, sub)) continue;
      hooks[event] = [...entries, { hooks: [{ type: "command", command: mine }] }];
      added.push(event);
    }
    if (!added.length && !upgraded.length) return { path: this.#file, action: "unchanged", note: `${this.#label} hooks already there` };
    const switched = this.#cli === HooksStep.NPX ? `${upgraded.join(", ")} now run through npx (${CLI_NAME} is not installed)` : `${upgraded.join(", ")} now run ${this.#cli} instead of npx`;
    const note = [added.length ? `${this.#label} hooks: ${added.join(", ")}` : "", upgraded.length ? switched : ""].filter(Boolean).join("; ");
    return { path: this.#file, action: now === null ? "create" : "update", content: `${JSON.stringify({ ...data, hooks }, null, 2)}\n`, note };
  }

  /** The command hooks run when the CLI is not installed. */
  static readonly NPX = `npx -y --package ${PACKAGE_NAME} ${CLI_NAME}`;

  /** The sources a session-start hook must run for: a new session, and after a compaction above all. */
  static readonly SESSION_SOURCES = ["startup", "compact"] as const;

  /**
   * Whether these entries already run this hook for every case it is for. A command counts only in a layout known
   * to run it — `<cli> hook <sub>`, `node <checkout>/dist/cli/main.js hook <sub>`, `npx [-y] --package <package>
   * <cli> hook <sub>`, or the plugin's `node <…>/hooks/run.mjs <sub>` — never by the words it happens to contain.
   * A session-start entry covers the sources its matcher matches whole (no matcher or "*": all of them).
   */
  static covers(entries: HookEntry[], event: string, sub: string): boolean {
    const running = entries.filter((e) => Array.isArray(e?.hooks) && e.hooks.some((h) => (h?.type === undefined || h.type === "command") && typeof h?.command === "string" && HooksStep.runs(h.command, sub)));
    if (event !== "SessionStart") return running.length > 0; // the other events take no matcher here
    return HooksStep.SESSION_SOURCES.every((source) => running.some((e) => HooksStep.#matches(e.matcher, source)));
  }

  static #matches(matcher: string | undefined, source: string): boolean {
    if (matcher === undefined || matcher === "" || matcher === "*") return true;
    try {
      return new RegExp(`^(?:${matcher})$`).test(source);
    } catch {
      return false; // a matcher that is not a pattern matches nothing we can rely on
    }
  }

  /** Whether a command line runs this CLI's `hook <sub>`, in one of the layouts above. */
  static runs(command: string, sub: string): boolean {
    const words = command.trim().split(/\s+/).map((w) => w.replace(/^["']|["']$/g, "").replaceAll("\\", "/"));
    const tail = (at: number) => words.length === at + 2 && words[at] === "hook" && words[at + 1] === sub;
    const isCli = (w: string) => w.split("/").pop()!.replace(/\.(cmd|exe|ps1)$/i, "") === CLI_NAME;
    const isNode = (w: string) => /(^|\/)node(\.exe)?$/.test(w);
    const first = words[0] ?? "";
    if (isCli(first)) return tail(1);
    if (isNode(first) && words.length === 3 && /(^|\/)hooks\/run\.mjs$/.test(words[1]!)) return words[2] === sub;
    if (isNode(first) && /(^|\/)dist\/cli\/main\.js$/.test(words[1] ?? "")) return tail(2);
    if (/(^|\/)npx(\.cmd)?$/.test(first)) {
      let at = 1;
      while (words[at] === "-y" || words[at] === "--yes") at++;
      const pkg = (w: string | undefined) => w !== undefined && (w === PACKAGE_NAME || w.startsWith(`${PACKAGE_NAME}@`));
      if ((words[at] === "--package" || words[at] === "-p") && pkg(words[at + 1])) at += 2;
      else if (words[at]?.startsWith("--package=") && pkg(words[at]!.slice("--package=".length))) at += 1;
      else return false;
      while (words[at] === "-y" || words[at] === "--yes") at++;
      return words[at] === CLI_NAME && tail(at + 1);
    }
    return false;
  }
}

/**
 * Claude Code's hooks, unless the product's plugin is enabled where this project runs: the plugin runs the same two
 * hooks, and both would run. Enabled means after Claude Code's own order — user settings, then the project's shared,
 * then its local ones, each key overriding the one before.
 */
export class ClaudeHooksStep extends HooksStep {
  readonly #settings: string[];
  readonly #file: string;

  /** `settings`: the files that may enable the plugin, weakest first */
  constructor(root: string, file: string, cli: string, settings: string[], also: string[], withStop = false) {
    super(root, file, cli, "Claude Code", also, withStop);
    this.#file = file;
    this.#settings = settings;
  }

  override plan(): SetupChange {
    const enabled: Record<string, unknown> = {};
    for (const path of this.#settings) {
      try {
        Object.assign(enabled, (JSON.parse(readFileSync(path, "utf8")) as { enabledPlugins?: Record<string, unknown> }).enabledPlugins ?? {});
      } catch {
        // missing or unreadable: it enables nothing
      }
    }
    const plugin = Object.entries(enabled).find(([id, on]) => on === true && id.startsWith(`${PRODUCT_NAME}@`));
    if (plugin) return { path: this.#file, action: "unchanged", note: `the ${PRODUCT_NAME} plugin (${plugin[0]}) is enabled and runs these hooks already`, plugin: true };
    return super.plan();
  }
}

/**
 * Keep a personal file out of git: Claude Code's settings.local.json holds this person's hooks, and `git add -A`
 * would commit it. When git does not ignore it already, a line goes in the repository's info/exclude — local to this
 * clone, never committed. A file that is tracked already is left as it is and said so; without git, nothing.
 */
export class LocalIgnoreStep extends SetupStep {
  readonly #file: string;

  constructor(root: string, file: string) {
    super(root);
    this.#file = file;
  }

  /** whether the file is there now */
  exists(): boolean {
    return existsSync(join(this.root, this.#file));
  }

  #git(args: string[]): { ok: boolean; out: string } {
    try {
      return { ok: true, out: execFileSync("git", args, { cwd: this.root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() };
    } catch {
      return { ok: false, out: "" };
    }
  }

  plan(): SetupChange {
    const exclude = this.#git(["rev-parse", "--git-path", "info/exclude"]);
    if (!exclude.ok || !exclude.out) return { path: this.#file, action: "unchanged", note: "git could not read this repository: not added to its ignore list" };
    const path = isAbsolute(exclude.out) ? exclude.out : join(this.root, exclude.out);
    const rel = relative(this.root, path);
    const shown = rel && !rel.startsWith("..") ? rel : path; // a linked worktree's is in the main checkout: say where
    if (this.#git(["ls-files", "--error-unmatch", "--", this.#file]).ok) return { path: shown, action: "unchanged", note: `${this.#file} is tracked by git already; untrack it (git rm --cached) to keep it personal` };
    if (this.#git(["check-ignore", "-q", "--", this.#file]).ok) return { path: shown, action: "unchanged", note: `${this.#file} already ignored` };
    // a rule that re-includes it (!…) in a .gitignore outranks info/exclude: adding a line there would not help
    const rule = this.#git(["check-ignore", "-v", "-n", "--no-index", "--", this.#file]).out.split("\t")[0] ?? "";
    const pattern = rule.split(":").slice(2).join(":");
    if (pattern.startsWith("!")) return { path: shown, action: "unchanged", note: `${this.#file} is not ignored: ${rule} re-includes it; change that rule to keep it out of git` };
    let link = false;
    try {
      link = lstatSync(path).isSymbolicLink();
    } catch {
      // not there yet
    }
    if (link) return { path: shown, action: "unchanged", note: `${shown} is a link; not changed. Add ${this.#file} to it yourself to keep it out of git` };
    const now = existsSync(path) ? readFileSync(path, "utf8") : null;
    const line = `/${this.#file.split(sep).join("/")}`;
    if (now?.split(/\r?\n/).includes(line)) return { path: shown, action: "unchanged", note: `${line} is in it, yet git does not ignore ${this.#file}: check your ignore rules` };
    const content = `${now ?? ""}${now && !now.endsWith("\n") ? "\n" : ""}${line}\n`;
    return { path: shown, absolute: path, action: now === null ? "create" : "update", content, note: `${this.#file} kept out of git (local to this clone)` };
  }
}

export type SetupClient = "claude" | "codex" | "all";

export interface SetupOptions {
  client: SetupClient;
  /** Claude Code hooks in the committed .claude/settings.json instead of the personal settings.local.json */
  shared: boolean;
  /** the environment's PATH, to tell whether the CLI is installed */
  path: string | undefined;
  /** the folder of the user's Claude Code settings (CLAUDE_CONFIG_DIR, else ~/.claude) */
  claudeConfig: string | undefined;
  /** process.platform: which file names an installed CLI has */
  platform: NodeJS.Platform;
  /** the Stop hook too (off by default: it acts only on commits with the work trailer) */
  withStop?: boolean;
}

/** The steps for a repository: instructions and hooks for each client asked for. */
export class ProjectSetup {
  readonly #steps: SetupStep[];
  readonly cli: string;

  constructor(root: string, opts: SetupOptions) {
    this.cli = ProjectSetup.cliCommand(opts.path, opts.platform);
    const claude = opts.client !== "codex";
    const codex = opts.client !== "claude";
    this.#steps = [
      ...(claude ? [new InstructionsStep(root, "CLAUDE.md"), ProjectSetup.#claudeHooks(root, opts, this.cli), ...(opts.shared ? [] : [new LocalIgnoreStep(root, join(".claude", "settings.local.json"))])] : []),
      ...(codex ? [new InstructionsStep(root, "AGENTS.md"), new HooksStep(root, join(".codex", "hooks.json"), this.cli, "Codex", [], opts.withStop ?? false)] : []),
    ];
  }

  static #claudeHooks(root: string, opts: SetupOptions, cli: string): ClaudeHooksStep {
    const [mine, other] = opts.shared ? ["settings.json", "settings.local.json"] : ["settings.local.json", "settings.json"];
    const settings = [...(opts.claudeConfig ? [join(opts.claudeConfig, "settings.json")] : []), join(root, ".claude", "settings.json"), join(root, ".claude", "settings.local.json")];
    return new ClaudeHooksStep(root, join(".claude", mine), cli, settings, [join(".claude", other)], opts.withStop ?? false);
  }

  /** The installed CLI when it is on PATH (hooks run often: no download each time), else npx. */
  static cliCommand(path: string | undefined, platform: NodeJS.Platform): string {
    const windows = platform === "win32";
    // a package runner's own bin folder (npx, pnpm dlx, bunx) is gone once init returns: hooks cannot run from it
    const temporary = (dir: string) => /[\\/](_npx|\.bun[\\/]install[\\/]cache)[\\/]|[\\/]dlx-[^\\/]+[\\/]|[\\/]bunx-[^\\/]+[\\/]/.test(`${dir}/`);
    const names = windows ? [`${CLI_NAME}.cmd`, `${CLI_NAME}.exe`, `${CLI_NAME}.ps1`] : [CLI_NAME];
    const runnable = (file: string) => {
      try {
        if (!statSync(file).isFile()) return false;
        if (!windows) accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    };
    const installed = (path ?? "").split(windows ? ";" : delimiter).some((dir) => dir && !temporary(dir) && names.some((n) => runnable(join(dir, n))));
    return installed ? CLI_NAME : HooksStep.NPX;
  }

  plan(): SetupChange[] {
    const changes: SetupChange[] = [];
    for (const step of this.#steps) {
      // the plugin keeps the hooks: no personal settings file is written, so there is nothing to keep out of git
      if (step instanceof LocalIgnoreStep && changes.some((c) => c.plugin) && !step.exists()) continue;
      changes.push(step.plan());
    }
    return changes;
  }

  /** Write every change; the plan is made first, so a file that cannot be read stops it before anything is written. */
  async apply(root: string): Promise<SetupChange[]> {
    const changes = this.plan();
    for (const c of changes) {
      if (c.action === "unchanged" || c.content === undefined) continue;
      const path = c.absolute ?? join(root, c.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, c.content);
    }
    return changes;
  }
}
