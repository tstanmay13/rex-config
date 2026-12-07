import { test } from "node:test";
import assert from "node:assert/strict";
import { deskItems, planMoves, ownRecord, GRACE_MS, MAX_PANES } from "../tui/desk-model.js";

const rec = (state, extra = {}) => ({ state, updated_at: "2026-12-07T10:00:00Z", ...extra });

test("ownRecord ignores child records such as the orchestrate label", () => {
  const records = [rec("done"), rec("blocked", { id: "orchestrate", msg: "⚑ 1 for you" })];
  assert.equal(ownRecord(records).state, "done");
});

test("Inbox lists questions first, then for-you, approvals and done", () => {
  const agents = [
    { block: "b1", session: "run-a", windowLabel: "u1", records: [rec("done", { msg: "PR open" })] },
    { block: "b2", session: "run-a", windowLabel: "u2", records: [rec("blocked", { kind: "question", msg: "Squash?" })] },
    { block: "b3", session: "run-b", windowLabel: "lead", records: [rec("working"), rec("blocked", { id: "orchestrate" })] },
  ];
  const forYou = { "2026-12-04-run-a": [{ key: "x", word: "ready", unit: "u1", ask: "Approve #123" }, { key: "y", word: "needs-you", ask: "Pick a name" }] };
  const rows = deskItems({ agents, forYou });
  assert.deepEqual(rows.map((r) => r.kind), ["ask", "foryou", "approve", "done"]);
  assert.equal(rows[0].text, "Squash?");
  assert.equal(rows[1].where, "run-a");
  assert.ok(!rows.some((r) => r.block === "b3"), "a working agent with only our label is not a row");
});

test("a dismissed done row stays hidden until the agent finishes again", () => {
  const agents = [{ block: "b1", session: "s", windowLabel: "u1", records: [rec("done")] }];
  const [row] = deskItems({ agents });
  assert.equal(deskItems({ agents, dismissed: new Set([row.key]) }).length, 0);
  const later = [{ ...agents[0], records: [rec("done", { updated_at: "2026-12-07T11:00:00Z" })] }];
  assert.equal(deskItems({ agents: later, dismissed: new Set([row.key]) }).length, 1);
});

test("a blocked pane is pulled in, the pinned one never is", () => {
  const r = planMoves({ asking: ["b1", "pin"], pinned: "pin" });
  assert.deepEqual(r.pull, ["b1"]);
  assert.deepEqual(Object.keys(r.desk), ["b1"]);
});

test("a focused pane is not pulled in or sent home", () => {
  assert.deepEqual(planMoves({ asking: ["b1"], focused: new Set(["b1"]) }).pull, []);
  const r = planMoves({ desk: { b1: { leftAt: 0 } }, asking: [], focused: new Set(["b1"]), now: GRACE_MS * 2 });
  assert.deepEqual(r.send, []);
  assert.ok(r.desk.b1);
});

test("an answered pane goes home only after the grace period", () => {
  let r = planMoves({ desk: { b1: {} }, asking: [], now: 1000 });
  assert.deepEqual(r.send, []);
  assert.equal(r.desk.b1.leftAt, 1000);
  r = planMoves({ desk: r.desk, asking: [], now: 1000 + GRACE_MS - 1 });
  assert.deepEqual(r.send, []);
  r = planMoves({ desk: r.desk, asking: [], now: 1000 + GRACE_MS });
  assert.deepEqual(r.send, ["b1"]);
  assert.deepEqual(r.desk, {});
});

test("asking again during the grace period keeps the pane and clears the timer", () => {
  const r = planMoves({ desk: { b1: { leftAt: 0 } }, asking: ["b1"], now: 5 });
  assert.deepEqual(r.send, []);
  assert.equal(r.desk.b1.leftAt, undefined);
});

test("no more than MAX_PANES panes are on the desk", () => {
  const asking = Array.from({ length: MAX_PANES + 2 }, (_, i) => `b${i}`);
  const r = planMoves({ asking });
  assert.equal(r.pull.length, MAX_PANES);
  assert.deepEqual(r.pull, asking.slice(0, MAX_PANES));
});

test("a pane you pulled in by hand stays until you send it back", () => {
  const r = planMoves({ desk: { b1: { manual: true } }, asking: [], now: GRACE_MS * 10 });
  assert.deepEqual(r.send, []);
  assert.ok(r.desk.b1.manual);
});
