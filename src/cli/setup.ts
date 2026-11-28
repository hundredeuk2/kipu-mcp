// `init`: set a repository up so agents use the ledger without being reminded each time. Each SetupStep owns one
// file: it reads what is there, says what it would change, and changes only that — never another part of the file,
// never a file it cannot read safely. Running it again changes nothing.

import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { CLI_NAME, PACKAGE_NAME, PRODUCT_NAME } from "../name.ts";

/** The block that tells an agent how to keep the ledger (also examples/AGENTS-snippet.md, kept equal by a test). */
export const AGENT_INSTRUCTIONS = `## Work-context ledger (${PRODUCT_NAME})
- At the start of a task, call \`resume_context\` (or read what the session-start hook printed).
- Keep the work item current with \`set_work_context\`: purpose, status (with a reason when it changes), next action.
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
}

export abstract class SetupStep {
  protected readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** What this step would change, without changing anything. Throws a SetupError when the file cannot be read safely. */
  abstract plan(): SetupChange;

  protected read(rel: string): string | null {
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
    const sep = now.endsWith("\n\n") ? "" : now.endsWith("\n") ? "\n" : "\n\n";
    return { path: this.#file, action: "update", content: `${now}${sep}${AGENT_INSTRUCTIONS}`, note: "agent instructions appended" };
  }
}

type HookEntry = { hooks?: Array<{ type?: string; command?: string }> };
type HookFile = { hooks?: Record<string, HookEntry[]> } & Record<string, unknown>;

/**
 * The session-start and Stop hooks in a JSON hook file, the shape Claude Code settings and Codex hooks.json share.
 * The session-start hook runs at startup and again after a compaction, when the summary matters most. Other keys
 * and hooks in the file stay as they are; a hook already running the command is not added twice.
 */
export class HooksStep extends SetupStep {
  readonly #file: string;
  readonly #cli: string;
  readonly #label: string;

  constructor(root: string, file: string, cli: string, label: string) {
    super(root);
    this.#file = file;
    this.#cli = cli;
    this.#label = label;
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
    for (const [event, sub] of [["SessionStart", "session-start"], ["Stop", "stop"]] as const) {
      const list = Array.isArray(hooks[event]) ? hooks[event]! : [];
      const has = list.some((e) => Array.isArray(e?.hooks) && e.hooks.some((h) => typeof h?.command === "string" && h.command.includes(`hook ${sub}`) && h.command.includes(CLI_NAME)));
      if (has) continue;
      hooks[event] = [...list, { hooks: [{ type: "command", command: `${this.#cli} hook ${sub}` }] }];
      added.push(event);
    }
    if (!added.length) return { path: this.#file, action: "unchanged", note: `${this.#label} hooks already there` };
    return { path: this.#file, action: now === null ? "create" : "update", content: `${JSON.stringify({ ...data, hooks }, null, 2)}\n`, note: `${this.#label} hooks: ${added.join(", ")}` };
  }
}

/**
 * Claude Code's hooks, unless the product's plugin is enabled for this project or this user: the plugin runs the same
 * two hooks, and both would run.
 */
export class ClaudeHooksStep extends HooksStep {
  readonly #settings: string[];
  readonly #file: string;

  /** `settings`: the files that may enable the plugin (the project's two, and the user's) */
  constructor(root: string, file: string, cli: string, settings: string[]) {
    super(root, file, cli, "Claude Code");
    this.#file = file;
    this.#settings = settings;
  }

  override plan(): SetupChange {
    const plugin = this.#settings.find((path) => {
      try {
        const enabled = (JSON.parse(readFileSync(path, "utf8")) as { enabledPlugins?: Record<string, unknown> }).enabledPlugins ?? {};
        return Object.entries(enabled).some(([id, on]) => on === true && id.startsWith(`${PRODUCT_NAME}@`));
      } catch {
        return false; // missing or unreadable: no plugin there
      }
    });
    if (plugin) return { path: this.#file, action: "unchanged", note: `the ${PRODUCT_NAME} plugin is enabled (${plugin}) and runs these hooks already` };
    return super.plan();
  }
}

export type SetupClient = "claude" | "codex" | "all";

export interface SetupOptions {
  client: SetupClient;
  /** Claude Code hooks in the committed .claude/settings.json instead of the personal settings.local.json */
  shared: boolean;
  /** the environment's PATH, to tell whether the CLI is installed */
  path: string | undefined;
  /** the user's home, for their Claude Code settings */
  home: string | undefined;
}

/** The steps for a repository: instructions and hooks for each client asked for. */
export class ProjectSetup {
  readonly #steps: SetupStep[];
  readonly cli: string;

  constructor(root: string, opts: SetupOptions) {
    this.cli = ProjectSetup.cliCommand(opts.path);
    const claude = opts.client !== "codex";
    const codex = opts.client !== "claude";
    this.#steps = [
      ...(claude ? [new InstructionsStep(root, "CLAUDE.md"), new ClaudeHooksStep(root, join(".claude", opts.shared ? "settings.json" : "settings.local.json"), this.cli, [join(root, ".claude", "settings.json"), join(root, ".claude", "settings.local.json"), ...(opts.home ? [join(opts.home, ".claude", "settings.json")] : [])])] : []),
      ...(codex ? [new InstructionsStep(root, "AGENTS.md"), new HooksStep(root, join(".codex", "hooks.json"), this.cli, "Codex")] : []),
    ];
  }

  /** The installed CLI when it is on PATH (hooks run often: no download each time), else npx. */
  static cliCommand(path: string | undefined): string {
    const installed = (path ?? "").split(delimiter).some((dir) => {
      if (!dir) return false;
      try {
        return statSync(join(dir, CLI_NAME)).isFile() || statSync(join(dir, `${CLI_NAME}.cmd`)).isFile();
      } catch {
        return false;
      }
    });
    return installed ? CLI_NAME : `npx -y --package ${PACKAGE_NAME} ${CLI_NAME}`;
  }

  plan(): SetupChange[] {
    return this.#steps.map((s) => s.plan());
  }

  /** Write every change; the plan is made first, so a file that cannot be read stops it before anything is written. */
  async apply(root: string): Promise<SetupChange[]> {
    const changes = this.plan();
    for (const c of changes) {
      if (c.action === "unchanged" || c.content === undefined) continue;
      const path = join(root, c.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, c.content);
    }
    return changes;
  }
}
