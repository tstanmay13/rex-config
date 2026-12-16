import { test } from "node:test";
import assert from "node:assert/strict";
import { rexSession, findLeads, boardRows, needsYou } from "../tui/lib/leads.js";

const rec = (state, extra = {}) => ({ state, updated_at: new Date(extra.t ?? 0).toISOString(), ...extra });
const agent = (address, records) => ({ address, records });
const state = (lead, extra = "") => `# run\n**Rex session:** s1 (session:01aa) · lead ${lead}\n${extra}`;

test("rexSession reads the lead block, and tolerates its absence", () => {
  assert.deepEqual(rexSession(state("block:01bb")), { label: "s1", session_id: "session:01aa", lead: "block:01bb" });
  assert.deepEqual(rexSession("**Rex session:** s1 (session:01aa)"), { label: "s1", session_id: "session:01aa", lead: null });
  assert.equal(rexSession("no line"), null);
});

test("findLeads keeps open runs with a lead block, workers never appear", () => {
  const runs = [
    { run: "2026-12-04-a", text: state("block:0a") },
    { run: "2026-12-04-b", text: state("block:0b", "**Closed:** done") },
    { run: "2026-12-04-c", text: "**Rex session:** s (session:01cc)" },
  ];
  const leads = findLeads(runs, [agent("block:0a", []), agent("block:worker", [])]);
  assert.deepEqual(leads.map((l) => [l.short, l.block, !!l.agent]), [["a", "block:0a", true]]);
});

test("boardRows: permission prompts, then questions, then finished turns with items for you; oldest first", () => {
  const leads = [
    { run: "r-working", short: "w", block: "w", agent: agent("w", [rec("working")]) },
    { run: "r-ask-new", short: "an", block: "an", agent: agent("an", [rec("blocked", { kind: "question", t: 2000 })]) },
    { run: "r-ask-old", short: "ao", block: "ao", agent: agent("ao", [rec("blocked", { kind: "question", t: 1000 })]) },
    { run: "r-perm", short: "p", block: "p", agent: agent("p", [rec("blocked", { kind: "permission", t: 3000 })]) },
    { run: "r-turn", short: "t", block: "t", agent: agent("t", [rec("done", { t: 500 })]) },
    { run: "r-turn-quiet", short: "tq", block: "tq", agent: agent("tq", [rec("done")]) },
  ];
  const rows = boardRows(leads, { "r-turn": [{ key: "x" }] });
  assert.deepEqual(rows.map((r) => r.block), ["p", "ao", "an", "t", "tq", "w"]);
  assert.deepEqual(rows.map(needsYou), [true, true, true, true, false, false]);
});

test("boardRows ignores the orchestrate child record when reading a lead's state", () => {
  const rows = boardRows([{ run: "r", short: "r", block: "a", agent: agent("a", [rec("working"), rec("blocked", { id: "orchestrate" })]) }]);
  assert.equal(rows[0].state, "working");
});

const row = (block, st) => ({ block, state: st, forYou: [] });

test("a PR waiting on someone else's review is not a need, and its section parses", async () => {
  const { reviewByRun } = await import("../tui/board-model.js");
  const text = "# State\n\n## For you\n\n## Waiting on review\n- #930 cache idempotency — Platform team, required [U1]\n\n## Units\n";
  const review = reviewByRun([{ run: "2026-12-01-idem", text }]);
  assert.deepEqual(review["2026-12-01-idem"], [{ unit: "U1", ask: "#930 cache idempotency — Platform team, required", pr: "930", prs: ["930"], about: true, url: null }]);
  const [row] = boardRows([{ run: "2026-12-01-idem", short: "idem", block: "b:1", agent: null }], {}, review);
  assert.equal(row.review.length, 1);
  assert.equal(needsYou({ ...row, state: "turn" }), false);
});

test("runProgress: merged or done units out of all but dropped", async () => {
  const { runProgress } = await import("../tui/lib/leads.js");
  const md = `## Units
| unit | stage | status | PR |
|---|---|---|---|
| U1 a | done | merged: in | #1 |
| U2 b | real-run | merged: needs a run | #2 |
| U3 c | done | waiting: demo | - |
| U4 d | build | working: on it | #4 |
| U5 e | build | dropped: not needed | - |
`;
  assert.deepEqual(runProgress(md), { done: 3, total: 4 });
  assert.equal(runProgress("# State\n"), null);
});

test("a punted run never needs you and sinks below the rest", () => {
  const leads = [
    { run: "p", short: "p", block: "block:1", agent: agent("block:1", [rec("blocked", { kind: "question", t: 1 })]) },
    { run: "q", short: "q", block: "block:2", agent: agent("block:2", [rec("working", { t: 2 })]) },
  ];
  const rows = boardRows(leads, {}, {}, new Set(["p"]));
  assert.deepEqual(rows.map((r) => r.run), ["q", "p"]);
  assert.equal(needsYou(rows[1]), false);
});
