import { test } from "node:test";
import assert from "node:assert/strict";
import { yardHerds, camp, hitAt, rescale } from "../tui/yard-model.js";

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

test("yardHerds gives each orchestrator a herd, sorted by name, with its workers", () => {
  const herds = yardHerds(rows, agents);
  assert.deepEqual(herds.map((l) => l.short), ["alpha", "zeta"]);
  assert.equal(herds[0].need, true);
  assert.equal(herds[0].mood, "blocked");
  assert.deepEqual(herds[0].workers.map((w) => [w.address, w.mood]), [["b:w1", "working"], ["b:w2", "idle"]]);
  // The lead in its own session is not counted as its own worker.
  assert.deepEqual(herds[1].workers, []);
  assert.equal(herds[1].mood, "working");
});

test("camp spreads herds over the field without overlapping and keeps them inside", () => {
  const f = { x0: 1, x1: 100, y0: 2, y1: 21 }; // a wide pane: 100 x 20
  const camps = [0, 1, 2, 3, 4].map((i) => camp(i, 5, f));
  for (const c of camps) {
    assert.ok(c.cx - c.rx >= f.x0 - 1 && c.cx + c.rx <= f.x1 + 1, `x inside: ${JSON.stringify(c)}`);
    assert.ok(c.cy >= f.y0 && c.cy <= f.y1, `y inside: ${JSON.stringify(c)}`);
  }
  // Distinct centres, and a wide pane puts more than one herd per row.
  assert.equal(new Set(camps.map((c) => `${c.cx},${c.cy}`)).size, 5);
  assert.ok(new Set(camps.map((c) => c.cy)).size < 5);
  // One herd gets the whole field.
  const one = camp(0, 1, f);
  assert.equal(one.cx, 51);
  assert.equal(one.cy, 12);
});

test("hitAt picks the sprite under a cell, the lower one where they overlap", () => {
  const size = { cols: 6, rows: 3 };
  const sprites = [{ key: "back", x: 10, y: 5 }, { key: "front", x: 12, y: 6 }];
  assert.equal(hitAt(sprites, 5, 10, size), "back");
  assert.equal(hitAt(sprites, 7, 13, size), "front");
  assert.equal(hitAt(sprites, 7, 16, size), "front");
  assert.equal(hitAt(sprites, 4, 10, size), null);
  assert.equal(hitAt(sprites, 9, 13, size), null);
});

test("rescale keeps the same fraction of the width", () => {
  assert.equal(rescale(40, 80, 120), 60);
  assert.equal(rescale(40, 80, 80), 40);
  assert.equal(rescale(40, 0, 80), 40);
});
