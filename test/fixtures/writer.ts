// Child process for the concurrency test: one "client" hammering the shared store.
// usage: node writer.ts <root> <label> <rounds> <decisionToSupersede>
import { Ledger, LedgerError } from "../../src/core/index.ts";

const [root, label, rounds, oldId] = process.argv.slice(2) as [string, string, string, string];
const ledger = new Ledger(root, { logs: { claudeDir: "/nonexistent", codexDir: "/nonexistent" } });
const result = { supersede: "", recorded: 0, duplicates: 0, updates: 0 };

const tasks: Array<Promise<void>> = [];
tasks.push(
  ledger
    .supersedeDecision({ old_id: oldId, choice: `${label} wins`, reason: "race", change_reason: `${label} replaced it`, decided_by: "agent" }, label)
    .then(
      () => void (result.supersede = "superseded"),
      (e: unknown) => void (result.supersede = e instanceof LedgerError ? e.code : String(e)),
    ),
);
for (let i = 0; i < Number(rounds); i++) {
  tasks.push(
    ledger.setWorkContext({ work_id: "shared", next_action: `${label}-${i}` }, label).then((r) => {
      if (r.status === "updated") result.updates++;
    }),
  );
  const input = { work_id: "shared", choice: `${label} choice ${i}`, reason: "load", decided_by: "agent", request_key: `${label}-${i}` };
  tasks.push(
    Promise.all([ledger.recordDecision(input, label), ledger.recordDecision(input, label)]).then((rs) => {
      for (const r of rs) r.status === "recorded" ? result.recorded++ : result.duplicates++;
    }),
  );
}
await Promise.all(tasks);
process.stdout.write(JSON.stringify(result));
