import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeCodeLogs } from "../src/core/logs/claude-code.ts";
import { CodexLogs } from "../src/core/logs/codex.ts";
import { SessionLogs } from "../src/core/logs/session-logs.ts";
import { CLAUDE_SESSION, CODEX_SESSION, FIXTURES, makeWorld } from "./helpers.ts";

describe("Claude Code adapter (synthetic fixture)", () => {
  it("finds a message by session and uuid and tells who spoke", async () => {
    const { logs, root } = await makeWorld();
    const user = await SessionLogs.fromEnv(logs).find("claude-code", root, CLAUDE_SESSION, "u-1");
    expect(user).toMatchObject({ status: "found", msg: { role: "user" } });
    const assistant = await SessionLogs.fromEnv(logs).find("claude-code", root, CLAUDE_SESSION, "a-1");
    expect(assistant).toMatchObject({ status: "found", msg: { role: "assistant", text: "Toss로 진행하겠습니다." } });
    for (const id of ["t-1", "m-meta", "m-cmd", "s-1", "c-sum", "g-task", "g-peer", "g-caveat", "g-hook", "g-esc", "g-transcript"]) {
      // c-sum: the compaction summary (written by the model); g-*: lines the client writes in the user's role
      expect(await SessionLogs.fromEnv(logs).find("claude-code", root, CLAUDE_SESSION, id)).toMatchObject({ status: "found", msg: { role: "other" } });
    }
    expect(await SessionLogs.fromEnv(logs).find("claude-code", root, CLAUDE_SESSION, "nope")).toEqual({ status: "not_found" });
    expect(await SessionLogs.fromEnv(logs).find("claude-code", root, "../../etc/passwd", "u-1")).toEqual({ status: "not_found" });
  });

  it("lists only the person's messages from this repository, newest first", async () => {
    const { logs, root } = await makeWorld();
    const r = await SessionLogs.fromEnv(logs).list("claude-code", root);
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.messages.map((m) => m.message)).toEqual(["u-3", "u-2", "u-1"]);
    const other = await SessionLogs.fromEnv(logs).list("claude-code", join(root, "..", "elsewhere"));
    expect(other).toEqual({ status: "ok", messages: [] });
    const filtered = await SessionLogs.fromEnv(logs).list("claude-code", root, { contains: "만료  시간" });
    expect(filtered.status === "ok" && filtered.messages.map((m) => m.message)).toEqual(["u-2"]);
  });

  it("answers unavailable instead of failing", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    expect(await SessionLogs.fromEnv(logs).list("claude-code", root)).toMatchObject({ status: "unavailable" });
    expect(await SessionLogs.fromEnv(logs).find("claude-code", root, CLAUDE_SESSION, "u-1")).toMatchObject({ status: "unavailable" });
    // a file that is not JSON Lines at all
    const dir = join(logs.claudeDir, "projects", ClaudeCodeLogs.projectDirName(root));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "bad.jsonl"), "<html>not a log</html>\n");
    expect(await SessionLogs.fromEnv(logs).find("claude-code", root, "bad", "u-1")).toMatchObject({ status: "unavailable" });
    expect(await SessionLogs.fromEnv(logs).list("claude-code", root)).toEqual({ status: "ok", messages: [] });
  });
});

describe("Codex adapter (synthetic fixture)", () => {
  it("finds a message by session and line", async () => {
    const { logs, root } = await makeWorld();
    expect(await SessionLogs.fromEnv(logs).find("codex", root, CODEX_SESSION, "line:3")).toMatchObject({ status: "found", msg: { role: "user", text: "캐시는 Redis 대신 메모리 LRU로 하자" } });
    expect(await SessionLogs.fromEnv(logs).find("codex", root, CODEX_SESSION, "line:5")).toMatchObject({ status: "found", msg: { role: "assistant" } });
    expect(await SessionLogs.fromEnv(logs).find("codex", root, CODEX_SESSION, "line:2")).toMatchObject({ status: "found", msg: { role: "other" } });
    expect(await SessionLogs.fromEnv(logs).find("codex", root, CODEX_SESSION, "line:99")).toEqual({ status: "not_found" });
  });

  it("lists typed user messages for sessions whose cwd is inside the repository", async () => {
    const { logs, root } = await makeWorld();
    const r = await SessionLogs.fromEnv(logs).list("codex", root);
    expect(r.status === "ok" && r.messages.map((m) => [m.session, m.message])).toEqual([
      [CODEX_SESSION, "line:6"],
      [CODEX_SESSION, "line:3"],
    ]);
  });

  it("skips torn lines appended by a running session", async () => {
    const { logs, root } = await makeWorld();
    await appendFile(join(logs.codexDir, "sessions", "2026", "11", "21", `rollout-2026-11-21T09-00-00-${CODEX_SESSION}.jsonl`), '{"timestamp": "2026-11-21T09:11');
    const r = await SessionLogs.fromEnv(logs).list("codex", root);
    expect(r.status === "ok" && r.messages.length).toBe(2);
  });
});

// ── 194 follow-up: project boundary (F194-02) and unrecognized formats (F194-04) ──

async function claudeSession(logs: { claudeDir: string }, cwd: string, session: string, lines: unknown[]) {
  const dir = join(logs.claudeDir, "projects", ClaudeCodeLogs.projectDirName(cwd));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${session}.jsonl`), lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
}

const userLine = (uuid: string, text: string, cwd?: string) => ({
  type: "user",
  uuid,
  timestamp: "2026-11-25T08:00:00.000Z",
  ...(cwd ? { cwd } : {}),
  message: { role: "user", content: text },
});

describe("project boundary", () => {
  it("a sibling folder whose name shares the prefix is not this project; a subfolder is", async () => {
    const { logs, root } = await makeWorld();
    await claudeSession(logs, `${root}-private`, "sib", [userLine("sib-u", "SIBLING_PRIVATE_CONTENT", `${root}-private`)]);
    await claudeSession(logs, join(root, "child"), "kid", [userLine("kid-u", "하위 폴더에서 한 말", join(root, "child"))]);
    const r = await SessionLogs.fromEnv(logs).list("claude-code", root);
    expect(r.status === "ok" && r.messages.map((m) => m.message)).toEqual(["kid-u", "u-3", "u-2", "u-1"]);
    expect(JSON.stringify(r)).not.toContain("SIBLING");
    expect(await SessionLogs.fromEnv(logs).find("claude-code", root, "sib", "sib-u")).toEqual({ status: "other_project" });
    expect(await SessionLogs.fromEnv(logs).find("claude-code", root, "kid", "kid-u")).toMatchObject({ status: "found", msg: { role: "user" } });
  });

  it("Codex lookups by id are limited to this project too", async () => {
    const { logs, root } = await makeWorld();
    expect(await SessionLogs.fromEnv(logs).find("codex", root, "33333333-cccc-4ddd-8eee-000000000003", "line:2")).toEqual({ status: "other_project" });
    expect(await SessionLogs.fromEnv(logs).find("codex", root, "44444444-0000-4000-8000-000000000004", "line:2")).toEqual({ status: "no_session" });
  });

  it("a session without a recorded cwd is left out and reported", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    await claudeSession(logs, root, "nocwd", [userLine("n-u", "cwd가 없는 세션")]);
    expect(await SessionLogs.fromEnv(logs).list("claude-code", root)).toEqual({ status: "unavailable", reason: "1 session file(s) whose project could not be determined" });
    expect(await SessionLogs.fromEnv(logs).find("claude-code", root, "nocwd", "n-u")).toMatchObject({ status: "unavailable" });
  });
});

describe("unrecognized log formats", () => {
  it("parsed lines in no known shape are unavailable, not an empty list", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    await claudeSession(logs, root, "newshape", [{ new_message_shape: "hello" }]);
    expect(await SessionLogs.fromEnv(logs).list("claude-code", root)).toEqual({ status: "unavailable", reason: "1 session file(s) in an unrecognized format" });
  });

  it("a summary-only session and a torn last line are normal", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    await claudeSession(logs, root, "summary", [{ type: "summary", summary: "s", leafUuid: "x" }]);
    await claudeSession(logs, root, "torn", [userLine("t-u", "잘린 줄 앞의 메시지", root), '{"type":"user","uuid":"t-2","mess']);
    const r = await SessionLogs.fromEnv(logs).list("claude-code", root);
    expect(r).toMatchObject({ status: "ok", messages: [{ message: "t-u" }] });
    expect("skipped" in r).toBe(false);
  });

  it("good sessions still list, with the unreadable ones reported next to them", async () => {
    const { logs, root } = await makeWorld();
    await claudeSession(logs, root, "garbage", ["<html>", "not a log</html>"]);
    const day = join(logs.codexDir, "sessions", "2026", "11", "23");
    await mkdir(day, { recursive: true });
    await writeFile(join(day, "rollout-2026-11-23T00-00-00-55555555-0000-4000-8000-000000000005.jsonl"), '{"kind":"thread","v":2}\n{"kind":"turn"}\n');
    const claude = await SessionLogs.fromEnv(logs).list("claude-code", root);
    expect(claude).toMatchObject({ status: "ok", skipped: "1 session file(s) in an unrecognized format" });
    const codex = await SessionLogs.fromEnv(logs).list("codex", root);
    expect(codex).toMatchObject({ status: "ok", skipped: "1 session file(s) in an unrecognized format" });
    expect(codex.status === "ok" && codex.messages).toHaveLength(2);
  });
});

describe("Codex adapter: current rollout format", () => {
  // what Codex 0.146+ writes: the person's words as an item_completed UserMessage, the model's copy as a
  // response_item, and injected context (AGENTS.md, environment) as response_item user messages too
  const rollout = (session: string, cwd: string) =>
    [
      { type: "session_meta", payload: { id: session, cwd } },
      { timestamp: "2026-11-27T10:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for the repo" }] } },
      { timestamp: "2026-11-27T10:00:01.000Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", id: "i-1", content: [{ type: "text", text: "결제는 토스로 가자", text_elements: [] }] } } },
      { timestamp: "2026-11-27T10:00:01.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "결제는 토스로 가자" }] } },
      { timestamp: "2026-11-27T10:00:05.000Z", type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", id: "i-2", content: [{ type: "text", text: "토스로 진행합니다" }] } } },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n";

  const zstd = (zlib as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync;

  it.skipIf(!zstd)("reads the person's words from item_completed, once, in plain and compressed rollouts", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    const day = join(logs.codexDir, "sessions", "2026", "11", "27");
    await mkdir(day, { recursive: true });
    const plain = "55555555-0000-4000-8000-000000000005";
    const packed = "66666666-0000-4000-8000-000000000006";
    await writeFile(join(day, `rollout-2026-11-27T10-00-00-${plain}.jsonl`), rollout(plain, root));
    await writeFile(join(day, `rollout-2026-11-27T09-00-00-${packed}.jsonl.zst`), zstd!(Buffer.from(rollout(packed, root))));
    const codex = SessionLogs.fromEnv(logs);

    for (const session of [plain, packed]) {
      expect(await codex.find("codex", root, session, "line:3")).toMatchObject({ status: "found", msg: { role: "user", text: "결제는 토스로 가자" } });
      expect(await codex.find("codex", root, session, "line:5")).toMatchObject({ status: "found", msg: { role: "assistant", text: "토스로 진행합니다" } });
    }
    const listed = await codex.list("codex", root);
    expect(listed.status === "ok" && listed.messages.map((m) => [m.session, m.message])).toEqual([
      [plain, "line:3"],
      [packed, "line:3"],
    ]);
  });

  it.skipIf(!zstd)("a compressed rollout that cannot be read is skipped or reported, never a crash", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    const day = join(logs.codexDir, "sessions", "2026", "11", "27");
    const session = "77777777-0000-4000-8000-000000000007";
    // a directory where a rollout file should be: opening it fails (EISDIR) like an unreadable or vanished file
    await mkdir(join(day, `rollout-2026-11-27T11-00-00-${session}.jsonl.zst`), { recursive: true });
    const codex = SessionLogs.fromEnv(logs);
    expect(["ok", "unavailable"]).toContain((await codex.list("codex", root)).status);
    expect((await codex.find("codex", root, session, "line:1")).status).toBe("unavailable");
  });

  it.skipIf(!zstd)("one corrupt compressed rollout is counted and skipped; the other sessions still list", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    const day = join(logs.codexDir, "sessions", "2026", "11", "27");
    await mkdir(day, { recursive: true });
    const good = "88888888-0000-4000-8000-000000000008";
    await writeFile(join(day, `rollout-2026-11-27T10-00-00-${good}.jsonl`), rollout(good, root));
    await writeFile(join(day, "rollout-2026-11-27T12-00-00-99999999-0000-4000-8000-000000000009.jsonl.zst"), "not zstd at all");
    const listed = await SessionLogs.fromEnv(logs).list("codex", root);
    expect(listed).toMatchObject({ status: "ok", skipped: "1 session file(s) in an unrecognized format" });
    expect(listed.status === "ok" && listed.messages.map((m) => m.session)).toEqual([good]);
  });

  it("a subagent's thread holds its parent agent's prompt, not the person's words", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    const day = join(logs.codexDir, "sessions", "2026", "11", "27");
    await mkdir(day, { recursive: true });
    const sub = "aaaaaaaa-0000-4000-8000-00000000000a";
    const lines = rollout(sub, root).split("\n");
    lines[0] = JSON.stringify({ type: "session_meta", payload: { id: sub, cwd: root, source: { subagent: { thread_spawn: { parent_thread_id: "p" } } } } });
    await writeFile(join(day, `rollout-2026-11-27T13-00-00-${sub}.jsonl`), lines.join("\n"));
    const codex = SessionLogs.fromEnv(logs);
    expect(await codex.find("codex", root, sub, "line:3")).toMatchObject({ status: "found", msg: { role: "other" } });
    expect(await codex.find("codex", root, sub, "line:4")).toMatchObject({ status: "found", msg: { role: "other" } });
    expect(await codex.list("codex", root)).toEqual({ status: "ok", messages: [] });
  });

  it("without zstd in this Node, a compressed session is said to need a newer Node, not to be missing", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    const day = join(logs.codexDir, "sessions", "2026", "11", "27");
    await mkdir(day, { recursive: true });
    const packed = "bbbbbbbb-0000-4000-8000-00000000000b";
    await writeFile(join(day, `rollout-2026-11-27T14-00-00-${packed}.jsonl.zst`), "compressed");
    class OldNodeCodexLogs extends CodexLogs {
      protected override get readsZstd() {
        return false;
      }
    }
    const old = new OldNodeCodexLogs(logs.codexDir);
    expect(await old.find(root, packed, "line:3")).toEqual({ status: "unavailable", reason: "compressed codex sessions need Node 22.15 or newer" });
    expect(await old.list(root)).toEqual({ status: "unavailable", reason: "1 compressed session file(s) need Node 22.15 or newer" });
  });

  it("reading a long log keeps memory flat (nothing piles up per line)", async () => {
    // 600,000 lines under a 48 MB heap: a reader that keeps anything per line runs out long before the end
    const file = join(await mkdtemp(join(tmpdir(), "kipu-long-")), "long.jsonl");
    const { stdout } = await promisify(execFile)(process.execPath, ["--max-old-space-size=48", join(FIXTURES, "long-log.ts"), file, "600000"]);
    expect(stdout).toBe("600000");
  });
});

describe("compactions in the session logs", () => {
  it("reads where a session was compacted and what it wrote, through the tools or the CLI, skipping subagents", async () => {
    const { logs, root, base } = await makeWorld({ logs: false });
    const dir = join(logs.claudeDir, "projects", ClaudeCodeLogs.projectDirName(root));
    await mkdir(dir, { recursive: true });
    const other = join(base, "other-repo");
    await mkdir(join(other, ".git"), { recursive: true });
    let n = 0;
    const line = (o: object) => JSON.stringify({ cwd: root, sessionId: "cli-session", timestamp: "2026-11-20T10:00:00.000Z", ...o });
    // a call and its result; ok=false is a refused or failed call
    const call = (name: string, input: object, ok = true, result = "", extra: object = {}) => {
      const id = `toolu_${++n}`;
      return [
        line({ type: "assistant", uuid: `a-${n}`, message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] }, ...extra }),
        line({ type: "user", uuid: `r-${n}`, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result, ...(ok ? {} : { is_error: true }) }] }, ...extra }),
      ];
    };
    await writeFile(
      join(dir, "cli-session.jsonl"),
      [
        line({ type: "user", uuid: "u", message: { role: "user", content: "go" } }),
        ...call("Bash", { command: 'cd ./x && kipu work set --id "pay" --purpose "fix --id wrong bug"' }),
        ...call("Bash", { command: 'node "/some checkout/dist/cli/main.js" supersede --choice z \\\n  --old d-1' }),
        ...call("Bash", { command: "kipu work set --purpose new" }, true, "created: w-made\n"),
        ...call("mcp__kipu__record_decision", { work_id: "auth", choice: "c" }),
        ...call("mcp__kipu__set_work_context", { purpose: "p" }, true, JSON.stringify({ status: "created", work: { id: "w-mcp" } })),
        // not writes to this ledger
        ...call("Bash", { command: 'echo "kipu work set --id echoed"' }),
        ...call("Bash", { command: `kipu work set --id foreign-root --root ${other}` }),
        ...call("Bash", { command: `KIPU_ROOT=${other} kipu decide --work foreign-env --choice c` }),
        ...call("Bash", { command: `cd ${other} && kipu work set --id foreign-cd` }),
        ...call("mcp__kipu__record_decision", { work_id: "refused", choice: "c" }, false, "provenance_unverified"),
        // a successful script whose kipu part may not have run, or wrote elsewhere: not read
        ...call("Bash", { command: "true || kipu work set --id or-branch" }),
        ...call("Bash", { command: "false && kipu work set --id skipped; true" }),
        ...call("Bash", { command: "echo hi # ; kipu work set --id comment" }),
        ...call("Bash", { command: "cat <<'EOF'\nkipu work set --id heredoc\nEOF" }),
        ...call("Bash", { command: `(cd ${other} && kipu work set --id subshell)` }),
        ...call("Bash", { command: `pushd ${other} && kipu work set --id pushd` }),
        ...call("Bash", { command: "cd - && kipu work set --id cd-back" }),
        ...call("Bash", { command: `export KIPU_ROOT=${other} && kipu work set --id exported` }),
        ...call("Bash", { command: `KIPU_ROOT=${other}\nkipu work set --id assigned` }),
        ...call("Bash", { command: "kipu work set --id $(cat id)" }),
        ...call("Bash", { command: "kipu work set --id from-pipe | head" }),
        ...call("Bash", { command: `builtin cd ${other} && kipu work set --id builtin-cd` }),
        ...call("Bash", { command: `command cd ${other} && kipu work set --id command-cd` }),
        ...call("Bash", { command: `FOO=1 cd ${other} && kipu work set --id prefixed-cd` }),
        ...call("Bash", { command: "cd ~someone/repo && kipu work set --id tilde-user" }),
        ...call("Bash", { command: "kipu work set --id helped --help" }),
        ...call("Bash", { command: "kipu decide --work helped-too --help=1" }),
        ...call("Bash", { command: "printf 'created: fake\\n' && kipu work set --purpose another" }, true, "created: fake\ncreated: w-real (active) another\n"),
        ...call("Bash", { command: "kipu work set --purpose one && kipu work set --purpose two" }, true, "created: w-one\ncreated: w-two\n"),
        ...call("Bash", { command: "kipu work set --id expanded-root --purpose p $FLAGS" }),
        ...call("Bash", { command: 'kipu work set --id quoted-expansion "$FLAGS"' }),
        ...call("Bash", { command: "kipu work set --id globbed --purpose *" }),
        ...call("Bash", { command: "cd -P && kipu work set --id cd-option" }),
        ...call("Bash", { command: "cd && kipu work set --id cd-home" }),
        ...call("Bash", { command: "cd ~/x && kipu work set --id cd-tilde" }),
        ...call("Bash", { command: "cd x && kipu work set --id cd-bare-name" }), // CDPATH may send it elsewhere
        ...call("Bash", { command: 'cd "./odd\\dir" && kipu work set --id dq-backslash' }), // bash keeps this backslash
        // literal text in single quotes is not expanded: still read
        ...call("Bash", { command: "kipu decide --work literal --choice '$5 plan *' --reason r --by agent" }),
        // a flag-shaped value is the value of --purpose, not an --id: the generated id is the one written
        ...call("Bash", { command: 'kipu work set --purpose "--id=flagged"' }, true, "created: w-flag (active) --id=flagged\n"),
        ...call("mcp__kipu__set_work_context", { work_id: "sidechain-work" }, true, "", { isSidechain: true }),
        line({ type: "system", subtype: "compact_boundary", uuid: "cb", timestamp: "2026-11-20T10:05:00.000Z", compactMetadata: { trigger: "auto", preTokens: 1.5, postTokens: -1 } }),
        line({ type: "system", subtype: "compact_boundary", uuid: "cb-side", isSidechain: true, timestamp: "2026-11-20T10:06:00.000Z", compactMetadata: { trigger: "auto" } }),
      ].join("\n"),
    );
    const found = await SessionLogs.fromEnv(logs).compactions(root);
    expect(found).toHaveLength(1); // the subagent's own compaction is not this session's
    expect(found[0]).toMatchObject({ client: "claude-code", trigger: "auto", tokens_before: null, tokens_after: null }); // counts must be whole and >= 0
    expect(found[0]!.wrote.works.sort()).toEqual(["auth", "literal", "pay", "w-flag", "w-made", "w-mcp"]);
    expect(found[0]!.wrote.decisions).toEqual(["d-1"]);
  });

  it("reads Codex CLI writes from completed commands that exited 0", async () => {
    const { logs, root } = await makeWorld({ logs: false });
    const day = join(logs.codexDir, "sessions", "2026", "11", "20");
    await mkdir(day, { recursive: true });
    const id = "44444444-dddd-4eee-8fff-000000000004";
    const item = (o: object) => JSON.stringify({ timestamp: "2026-11-20T10:00:00.000Z", type: "event_msg", payload: { type: "item_completed", item: o } });
    const command = (script: string, exit: number) => item({ type: "CommandExecution", command: ["/bin/zsh", "-lc", script], cwd: root, status: exit === 0 ? "completed" : "failed", exit_code: exit, aggregated_output: "" });
    await writeFile(
      join(day, `rollout-2026-11-20T10-00-00-${id}.jsonl`),
      [
        JSON.stringify({ timestamp: "2026-11-20T10:00:00.000Z", type: "session_meta", payload: { id, cwd: root, source: "cli" } }),
        command("kipu work set --id from-cli --next x", 0),
        command("kipu work set --id failed-cli --next x", 1),
        item({ type: "McpToolCall", server: "kipu", tool: "set_work_context", arguments: { work_id: "refused-mcp" }, status: "completed", result: { isError: true, content: [] } }),
        item({ type: "McpToolCall", server: "kipu", tool: "set_work_context", arguments: { work_id: "from-mcp" }, status: "completed", result: { content: [] } }),
        JSON.stringify({ timestamp: "2026-11-20T10:05:00.000Z", type: "compacted", payload: { message: "" } }),
      ].join("\n") + "\n",
    );
    const found = await SessionLogs.fromEnv(logs).compactions(root);
    expect(found.map((c) => c.wrote.works.sort())).toEqual([["from-cli", "from-mcp"]]);
  });

  it("one unreadable session file loses only its own marks", async () => {
    const { logs, root } = await makeWorld();
    class Flaky extends ClaudeCodeLogs {
      protected override async *jsonLines(path: string, keep?: (line: string) => boolean) {
        if (keep && path.endsWith("broken.jsonl")) throw new Error("EIO"); // its cwd reads fine; the scan fails
        yield* super.jsonLines(path, keep);
      }
    }
    const dir = join(logs.claudeDir, "projects", ClaudeCodeLogs.projectDirName(root));
    await writeFile(join(dir, "broken.jsonl"), JSON.stringify({ type: "user", cwd: root, uuid: "x", timestamp: "2026-11-20T09:00:00.000Z", message: { role: "user", content: "x" } }));
    const found = await new Flaky(logs.claudeDir).compactions(root);
    expect(found.map((c) => c.trigger)).toEqual(["manual"]); // the fixture session's mark survives
  });
});

describe("Codex compactions with many other sessions", () => {
  it("finds this project's marks however many newer rollouts other projects have", async () => {
    const { logs, root } = await makeWorld();
    const day = join(logs.codexDir, "sessions", "2026", "11", "29");
    await mkdir(day, { recursive: true });
    for (let i = 0; i < 305; i++) {
      const id = `99999999-0000-4000-8000-${String(i).padStart(12, "0")}`;
      await writeFile(join(day, `rollout-2026-11-29T10-00-${String(i).padStart(3, "0")}-${id}.jsonl`), JSON.stringify({ timestamp: "2026-11-29T10:00:00.000Z", type: "session_meta", payload: { id, cwd: "/elsewhere", source: "cli" } }) + "\n");
    }
    const found = await SessionLogs.fromEnv(logs).compactions(root);
    expect(found.filter((c) => c.client === "codex").map((c) => c.wrote.works)).toEqual([["a"]]);
  });
});
