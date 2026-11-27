// Records as Markdown files under <repo>/<STORE_DIR>/: work/<id>.md and decisions/<id>.md, written atomically
// through a temp folder, serialized by lock files. Nothing here knows what a record means; the codecs read them.

import { appendFile, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { STORE_DIR } from "../../name.ts";
import { LedgerError } from "../errors.ts";
import { FormatError, formatDocument, parseDocument, type Frontmatter } from "../frontmatter.ts";
import { clearDeadLock, createFile, ensureFile, LockTimeoutError, ownerState, readLockOwner, replaceFile, withLock } from "../fsutil.ts";
import { isSafeId } from "../ids.ts";
import { LOCAL_CONFIG_FILE } from "../scope.ts";
import { appendUsage, readUsage, type UsageEntry } from "../usage.ts";
import type { DecisionRecord, WorkRecord } from "../domain/records.ts";
import { DecisionCodec, RecordError, WorkCodec, type RecordCodec } from "./codecs.ts";
import type { RecordStore, Snapshot, Stored } from "./record-store.ts";

const GITIGNORE = "# local-only: usage log for measurement, temp files, locks, personal settings\nusage.jsonl\ntmp/\nlocks/\nconfig.local.json\n";

export class MarkdownRecordStore implements RecordStore {
  readonly root: string;
  readonly dir: string;
  readonly #work: RecordCodec<WorkRecord>;
  readonly #decisions: RecordCodec<DecisionRecord>;

  constructor(root: string, codecs: { work?: RecordCodec<WorkRecord>; decisions?: RecordCodec<DecisionRecord> } = {}) {
    this.root = root;
    this.dir = join(root, STORE_DIR);
    this.#work = codecs.work ?? new WorkCodec();
    this.#decisions = codecs.decisions ?? new DecisionCodec();
  }

  get workDir(): string {
    return join(this.dir, "work");
  }
  get decisionsDir(): string {
    return join(this.dir, "decisions");
  }
  get usageFile(): string {
    return join(this.dir, "usage.jsonl");
  }
  private get tmpDir(): string {
    return join(this.dir, "tmp");
  }
  private get lockDir(): string {
    return join(this.dir, "locks");
  }

  async exists(): Promise<boolean> {
    try {
      return (await stat(this.dir)).isDirectory();
    } catch {
      return false;
    }
  }

  async init(): Promise<void> {
    await ensureFile(join(this.dir, ".gitignore"), GITIGNORE);
    if (!(await this.ignoresLocalConfig())) await appendFile(join(this.dir, ".gitignore"), `${LOCAL_CONFIG_FILE}\n`); // stores made before local settings
  }

  async localConfigUnignored(): Promise<boolean> {
    return !!(await stat(join(this.dir, LOCAL_CONFIG_FILE)).catch(() => null)) && !(await this.ignoresLocalConfig());
  }

  private async ignoresLocalConfig(): Promise<boolean> {
    const text = await readFile(join(this.dir, ".gitignore"), "utf8").catch(() => "");
    return text.split(/\r?\n/).some((l) => l.trim() === LOCAL_CONFIG_FILE || l.trim() === `/${LOCAL_CONFIG_FILE}`);
  }

  async lock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await withLock(this.lockDir, name, fn);
    } catch (error) {
      if (error instanceof LockTimeoutError) throw new LedgerError("busy", error.message);
      throw error;
    }
  }

  async locks(clearDead: boolean) {
    const out: Array<{ name: string; state: "alive" | "dead" | "unknown" | "cleared" }> = [];
    for (const name of await readdir(this.lockDir).catch(() => [] as string[])) {
      if (!name.endsWith(".lock")) continue;
      const path = join(this.lockDir, name);
      if (clearDead) {
        const state = await clearDeadLock(path);
        if (state === "dead") out.push({ name, state: "cleared" });
        else if (state !== "missing") out.push({ name, state });
        continue;
      }
      const owner = await readLockOwner(path);
      if (owner !== "missing") out.push({ name, state: ownerState(owner) });
    }
    return out;
  }

  async appendUsage(entry: UsageEntry): Promise<void> {
    if (!(await this.exists())) return;
    await appendUsage(this.usageFile, entry).catch(() => undefined);
  }

  readUsage(): Promise<UsageEntry[]> {
    return readUsage(this.usageFile);
  }

  // ── reading ──

  private async readRaw(path: string): Promise<{ fm: Frontmatter; body: string } | null> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      return parseDocument(text);
    } catch (error) {
      if (error instanceof FormatError) throw new LedgerError("invalid_record", `${path}: ${error.message}`);
      throw error;
    }
  }

  private async readOne<T>(dir: string, label: string, id: string, codec: RecordCodec<T>): Promise<Stored<T> | null> {
    const raw = await this.readRaw(join(dir, `${id}.md`));
    if (!raw) return null;
    try {
      return { record: codec.decode(raw.fm, raw.body, id), ...raw };
    } catch (error) {
      if (error instanceof RecordError) throw new LedgerError("invalid_record", `${label}/${id}.md: ${error.message}`);
      throw error;
    }
  }

  readWork(id: string): Promise<Stored<WorkRecord> | null> {
    return this.readOne(this.workDir, "work", id, this.#work);
  }

  readDecision(id: string): Promise<Stored<DecisionRecord> | null> {
    return this.readOne(this.decisionsDir, "decisions", id, this.#decisions);
  }

  async load(): Promise<Snapshot> {
    const snap: Snapshot = { work: new Map(), decisions: new Map(), successor: new Map(), warnings: [], filesRead: 0, skipped: [] };
    const skip = (path: string, reason: string) => {
      snap.warnings.push(`${path}: ${reason}`);
      snap.skipped.push({ path, reason });
    };
    const readAll = async <T>(dir: string, label: string, codec: RecordCodec<T>, into: Map<string, T>) => {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        return;
      }
      for (const name of names.sort()) {
        if (!name.endsWith(".md")) continue;
        const id = name.slice(0, -3);
        if (!isSafeId(id)) {
          skip(`${label}/${name}`, "file name is not a valid id");
          continue;
        }
        try {
          const { fm, body } = parseDocument(await readFile(join(dir, name), "utf8"));
          into.set(id, codec.decode(fm, body, id));
          snap.filesRead++;
        } catch (error) {
          if (error instanceof FormatError || error instanceof RecordError) skip(`${label}/${name}`, error.message);
          else throw error;
        }
      }
    };
    await readAll(this.workDir, "work", this.#work, snap.work);
    await readAll(this.decisionsDir, "decisions", this.#decisions, snap.decisions);
    for (const d of snap.decisions.values()) {
      if (d.superseded_by) snap.successor.set(d.id, d.superseded_by);
    }
    for (const d of [...snap.decisions.values()].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
      if (d.supersedes) snap.successor.set(d.supersedes, d.id);
    }
    return snap;
  }

  // ── writing ──

  async createWork(work: WorkRecord): Promise<void> {
    await createFile(join(this.workDir, `${work.id}.md`), this.#work.encodeDocument(work), this.tmpDir);
  }

  async replaceWork(previous: Stored<WorkRecord>, work: WorkRecord): Promise<void> {
    // keep any extra keys and the free-form body a person may have added (a cleared waiting_on_user goes)
    const { waiting_on_user: _old, ...kept } = previous.fm;
    const fm = { ...kept, ...this.#work.encode(work).fm };
    await replaceFile(join(this.workDir, `${work.id}.md`), formatDocument(fm, previous.body), this.tmpDir);
  }

  async createDecision(decision: DecisionRecord): Promise<void> {
    await createFile(join(this.decisionsDir, `${decision.id}.md`), this.#decisions.encodeDocument(decision), this.tmpDir);
  }

  async markSuperseded(oldId: string, newId: string): Promise<void> {
    const old = await this.readDecision(oldId);
    if (!old || (old.record.status === "superseded" && old.record.superseded_by === newId)) return;
    const fm = { ...old.fm, status: "superseded", superseded_by: newId };
    await replaceFile(join(this.decisionsDir, `${oldId}.md`), formatDocument(fm, old.body), this.tmpDir);
  }
}
