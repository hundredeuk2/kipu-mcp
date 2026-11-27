// Child process for the long-log regression: reads a JSONL file of `lines` lines through SessionLogSource.jsonLines
// under a small heap, keeping nothing, and prints the line count. Run with --max-old-space-size to cap the heap.
// usage: node --max-old-space-size=<MB> long-log.ts <file> <lines>
import { writeFileSync } from "node:fs";
import { CodexLogs } from "../../src/core/logs/codex.ts";

const [file, count] = process.argv.slice(2) as [string, string];
writeFileSync(file, "{}\n".repeat(Number(count)));

class Reader extends CodexLogs {
  async count(path: string): Promise<number> {
    let n = 0;
    for await (const _ of this.jsonLines(path)) n++;
    return n;
  }
}
process.stdout.write(String(await new Reader("/nonexistent").count(file)));
