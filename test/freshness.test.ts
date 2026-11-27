import { describe, expect, it } from "vitest";
import { renderResume } from "../src/core/context.ts";
import { CLOSED_WAITING_REASON, OLD_NEXT_REASON } from "../src/core/freshness.ts";
import { Ledger } from "../src/core/ledger.ts";
import { makeWorld } from "./helpers.ts";

async function setup() {
  const world = await makeWorld();
  let t = Date.parse("2026-11-26T09:00:00.000Z");
  const ledger = new Ledger(world.root, { logs: world.logs, now: () => new Date((t += 1000)) });
  await ledger.setWorkContext({ work_id: "goal", purpose: "목표 지도" }, "claude-code");
  await ledger.setWorkContext({ work_id: "screen", purpose: "화면 단순화", next_action: "결함 9건 수정 → 재검증" }, "codex");
  return ledger;
}

describe("records that are no longer true (work 202 case)", () => {
  it("a close that leaves the old next action is reported where agents look, until it is fixed", async () => {
    const ledger = await setup();
    const closed = await ledger.setWorkContext({ work_id: "screen", status: "done", reason: "5차 통과" }, "claude-code");
    expect(closed).toMatchObject({ status: "updated", needs_update: OLD_NEXT_REASON });

    const r = await ledger.resume({});
    expect(r.found && r.work.id).toBe("goal");
    expect(r.found && r.needs_update).toEqual([{ work: "screen", reason: OLD_NEXT_REASON }]);
    const text = renderResume(r);
    expect(text).toContain(`Needs update: screen — ${OLD_NEXT_REASON}`);
    expect((await ledger.doctor(false)).issues).toContain(`work/screen.md: ${OLD_NEXT_REASON}`);
    const graphStale = async () => Object.fromEntries((await ledger.goalGraph({ activity: false })).works.map((w) => [w.id, w.needs_update]));
    expect(await graphStale()).toEqual({ goal: undefined, screen: ["closed_with_old_next"] }); // a code for screens, absent when none

    const cleared = await ledger.setWorkContext({ work_id: "screen", next_action: "", reason: "끝남" }, "claude-code");
    expect(cleared).not.toHaveProperty("needs_update");
    const after = await ledger.resume({});
    expect(after.found && after).not.toHaveProperty("needs_update");
    expect(renderResume(after)).not.toContain("Needs update");
    expect((await ledger.doctor(false)).issues.join("\n")).not.toContain("work/screen.md");
    expect(await graphStale()).toEqual({ goal: undefined, screen: undefined });
  });

  it("closing and setting the next action in one call is not flagged", async () => {
    const ledger = await setup();
    const closed = await ledger.setWorkContext({ work_id: "screen", status: "done", next_action: "dogfood-2w 실사용으로 이어진다", reason: "통과" }, "claude-code");
    expect(closed).not.toHaveProperty("needs_update");
    const r = await ledger.resume({});
    expect(r.found && r).not.toHaveProperty("needs_update");
  });

  it("the summary says when it was made, in local time", async () => {
    const ledger = await setup();
    const r = await ledger.resume({});
    expect(r.found && r.as_of).toMatch(/^2026-11-2\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/);
    expect(renderResume(r).split("\n")[1]).toMatch(/^As of 2026-11-2\d \d\d:\d\d [+-]\d\d:\d\d; later records: resume_context$/);
  });
});

describe("what a work waits for from the person (lost in a next action before)", () => {
  it("is said first in the summary for every open work, kept on the graph, and flagged once the work closes", async () => {
    const ledger = await setup();
    await ledger.setWorkContext({ work_id: "screen", waiting_on_user: "main 병합 승인", reason: "구현 끝" }, "claude-code");
    await ledger.setWorkContext({ work_id: "goal", next_action: "실사용", reason: "진행" }, "claude-code");

    const r = await ledger.resume({});
    expect(r.found && r.work.id).toBe("goal"); // another work leads the summary
    expect(r.found && r.waiting_on_user).toEqual([{ work: "screen", purpose: "화면 단순화", ask: "main 병합 승인" }]);
    expect(renderResume(r).split("\n")[2]).toBe("Waiting on you: screen (화면 단순화) — main 병합 승인");
    const waitingOf = async () => Object.fromEntries((await ledger.goalGraph({ activity: false })).works.map((w) => [w.id, w.waiting_on_user]));
    expect(await waitingOf()).toEqual({ goal: undefined, screen: "main 병합 승인" });

    const closed = await ledger.setWorkContext({ work_id: "screen", status: "done", next_action: "", reason: "병합됨" }, "claude-code");
    expect(closed).toMatchObject({ status: "updated", needs_update: CLOSED_WAITING_REASON });
    const after = await ledger.resume({});
    expect(after.found && after).not.toHaveProperty("waiting_on_user"); // a closed work waits for nobody
    expect(after.found && after.needs_update).toEqual([{ work: "screen", reason: CLOSED_WAITING_REASON }]);
    expect((await ledger.goalGraph({ activity: false })).works.find((w) => w.id === "screen")?.needs_update).toEqual(["closed_still_waiting"]);

    const cleared = await ledger.setWorkContext({ work_id: "screen", waiting_on_user: "", reason: "승인받음" }, "claude-code");
    expect(cleared).not.toHaveProperty("needs_update");
    expect(await waitingOf()).toEqual({ goal: undefined, screen: undefined });
    expect(renderResume(await ledger.resume({}))).not.toContain("Waiting on you");
  });
});
