import { test } from "node:test";
import assert from "node:assert/strict";
import { yardLanes, laneAt, lanesThatFit, rescale, laneLabel } from "../tui/yard-model.js";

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

test("laneAt maps a clicked row to its lane; lanes stack from the top row", () => {
  // Two lanes of 5 rows from row 3: rows 3-7 and 8-12.
  assert.equal(laneAt(3, 2, 3, 5), 0);
  assert.equal(laneAt(7, 2, 3, 5), 0);
  assert.equal(laneAt(8, 2, 3, 5), 1);
  assert.equal(laneAt(13, 2, 3, 5), -1);
  assert.equal(laneAt(2, 2, 3, 5), -1);
  assert.equal(lanesThatFit(22, 3, 5), 4);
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
