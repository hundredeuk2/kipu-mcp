// Child process for the 194 F194-01 regression: one writer that stalls inside its critical sections.
// usage: node slow-writer.ts <root> <label> <delayMs> <decisionToSupersede>
// With delayMs > 0, the first work read and the first decision read each stall for delayMs while the
// lock is held, and "locked:<kind>" is printed when the stall starts.
import { Ledger, LedgerError, MarkdownRecordStore } from "../../src/core/index.ts";

const [root, label, delay, oldId] = process.argv.slice(2) as [string, string, string, string];
const delayMs = Number(delay);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The real store, except that its first work read and first decision read stall while the caller holds the lock. */
class StallingStore extends MarkdownRecordStore {
  #stalled = { work: delayMs === 0, decision: delayMs === 0 };

  private async stall(kind: "work" | "decision") {
    if (this.#stalled[kind]) return;
    this.#stalled[kind] = true;
    process.stdout.write(`locked:${kind}\n`);
    await sleep(delayMs);
  }

  override async readWork(id: string) {
    const result = await super.readWork(id);
    await this.stall("work");
    return result;
  }

  override async readDecision(id: string) {
    const result = await super.readDecision(id);
    await this.stall("decision");
    return result;
  }
}

const ledger = new Ledger(root, { logs: { claudeDir: "/nonexistent", codexDir: "/nonexistent" } }, { store: new StallingStore(root) });

const outcome = { work: "", supersede: "" };
await Promise.all([
  ledger.setWorkContext({ work_id: "shared", next_action: `${label} next` }, label).then(
    (r) => void (outcome.work = r.status),
    (e: unknown) => void (outcome.work = e instanceof LedgerError ? e.code : String(e)),
  ),
  ledger.supersedeDecision({ old_id: oldId, choice: `${label} wins`, reason: "slow", change_reason: `${label} replaced it`, decided_by: "agent" }, label).then(
    (r) => void (outcome.supersede = r.status),
    (e: unknown) => void (outcome.supersede = e instanceof LedgerError ? e.code : String(e)),
  ),
]);
process.stdout.write(`result:${JSON.stringify(outcome)}\n`);
