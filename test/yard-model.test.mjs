import { test } from "node:test";
import assert from "node:assert/strict";
import { yardLanes, laneBounds, laneAt, rescale, laneLabel } from "../tui/yard-model.js";

// Field names match boardRows() and listAgents() (address, space, status).
const rows = [
  { run: "r-zeta", short: "zeta", block: "b:z", session_id: "s:z", state: "working", since: 1, forYou: [] },
  { run: "r-alpha", short: "alpha", block: "b:a", session_id: "s:a", state: "ask", since: 2, forYou: [] },
];
const agents = [
  { address: "b:a", space: "s:ws", status: "blocked" },        // the lead, moved to the workstation
  { address: "b:w1", space: "s:a", status: "working" },
  { address: "b:w2", space: "s:a", status: "idle" },
  { address: "b:z", space: "s:z", status: "working" },          // a lead in its own session
  { address: "b:other", space: "s:elsewhere", status: "working" },
];

test("yardLanes gives each orchestrator a lane, sorted by name, with its workers", () => {
  const lanes = yardLanes(rows, agents);
  assert.deepEqual(lanes.map((l) => l.short), ["alpha", "zeta"]);
  assert.equal(lanes[0].need, true);
  assert.equal(lanes[0].mood, "blocked");
  assert.deepEqual(lanes[0].workers.map((w) => [w.address, w.mood]), [["b:w1", "working"], ["b:w2", "idle"]]);
  // The lead in its own session is not counted as its own worker.
  assert.deepEqual(lanes[1].workers, []);
  assert.equal(lanes[1].mood, "working");
});

test("laneBounds splits the width and keeps sprites inside it", () => {
  assert.deepEqual(laneBounds(0, 2, 80), { lo: 4, hi: 36 });
  assert.deepEqual(laneBounds(1, 2, 80), { lo: 44, hi: 76 });
  const narrow = laneBounds(0, 4, 20);
  assert.ok(narrow.lo <= narrow.hi);
});

test("laneAt maps a clicked column to its lane", () => {
  assert.equal(laneAt(1, 2, 80), 0);
  assert.equal(laneAt(40, 2, 80), 0);
  assert.equal(laneAt(41, 2, 80), 1);
  assert.equal(laneAt(80, 2, 80), 1);
  assert.equal(laneAt(5, 0, 80), -1);
});

test("rescale keeps the same fraction of the width", () => {
  assert.equal(rescale(40, 80, 120), 60);
  assert.equal(rescale(40, 80, 80), 40);
  assert.equal(rescale(40, 0, 80), 40);
});

test("laneLabel fits the name and status into the lane", () => {
  const [a, z] = yardLanes(rows, agents);
  const l = laneLabel(a, 30);
  assert.equal(l.name + l.tail, "alpha ! needs you");
  const tiny = laneLabel(z, 6);
  assert.ok([...(tiny.name + tiny.tail)].length <= 6);
  assert.equal(laneLabel({ ...z, workers: [{ mood: "working" }, { mood: "working" }] }, 40).tail, " · 2 working");
});
