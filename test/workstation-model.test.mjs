import { test } from "node:test";
import assert from "node:assert/strict";
import { rexSession, findLeads, boardRows, planSlot, holdLeads, promptText, lastReply, needsYou, GRACE_MS } from "../tui/workstation-model.js";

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

test("planSlot fills an empty slot with the first lead that needs you", () => {
  assert.deepEqual(planSlot({ rows: [row("a", "working"), row("b", "ask")] }), { pull: "b", send: null, slot: { block: "b" } });
  assert.deepEqual(planSlot({ rows: [row("a", "working")] }), { pull: null, send: null, slot: null });
});

test("planSlot keeps an answered lead for the grace period, then gives way only to a waiting lead", () => {
  const rows = [row("a", "working"), row("b", "ask")];
  let p = planSlot({ slot: { block: "a" }, rows, now: 1000 });
  assert.equal(p.send, null);
  assert.equal(p.slot.leftAt, 1000);
  p = planSlot({ slot: p.slot, rows, now: 1000 + GRACE_MS });
  assert.deepEqual([p.send, p.pull], ["a", "b"]);
  // Nobody else waiting: the answered lead stays so you can watch it.
  p = planSlot({ slot: { block: "a", leftAt: 0 }, rows: [row("a", "working")], now: 10 * GRACE_MS });
  assert.deepEqual([p.send, p.pull], [null, null]);
});

test("planSlot never swaps while you are typing, nor while the slot lead still needs you", () => {
  const rows = [row("a", "working"), row("b", "perm")];
  assert.equal(planSlot({ slot: { block: "a", leftAt: 0 }, rows, typing: true, now: 10 * GRACE_MS }).send, null);
  const p = planSlot({ slot: { block: "a", leftAt: 5 }, rows: [row("a", "ask"), row("b", "perm")], now: 10 * GRACE_MS });
  assert.equal(p.send, null);
  assert.equal(p.slot.leftAt, undefined);
});

test("planSlot frees the slot when its lead's pane or run is gone", () => {
  const p = planSlot({ slot: { block: "a" }, rows: [row("b", "ask")] });
  assert.deepEqual([p.send, p.pull], ["a", "b"]);
});

const SCREEN = `⏺ Earlier reply.

❯ please merge
  the two PRs

  Ran 2 shell commands

⏺ Merged #1. #2 needs your approval:
  - check A
  - check B

⏺ Running gh pr view 2
  ⎿  ok
✻ Churned for 14s · done 11:27 AM

※ recap: Two PRs; #1 merged, #2 waits on your approval. (turn off recaps in /config)

──────────
❯ draft text here
──────────
  ⏵⏵ auto mode on (shift+tab to cycle)`;

test("lastReply returns the reply after your last message, without tool lines, and the recap", () => {
  const r = lastReply(SCREEN);
  assert.equal(r.recap, "Two PRs; #1 merged, #2 waits on your approval.");
  assert.deepEqual(r.lines, ["Merged #1. #2 needs your approval:", "  - check A", "  - check B"]);
});

test("promptText reads what is typed in the prompt line", () => {
  assert.equal(promptText(SCREEN), "draft text here");
  assert.equal(promptText(SCREEN.replace("❯ draft text here", "❯ ")), "");
});

test("a lead sent home stays home until its status changes", () => {
  const rows = [
    { block: "b:a", state: "ask", since: 100, forYou: [] },
    { block: "b:b", state: "ask", since: 200, forYou: [] },
  ];
  const held = holdLeads({}, rows, "b:a");
  assert.deepEqual(held, { "b:a": 100 });
  assert.equal(planSlot({ slot: null, rows, held }).pull, "b:b");
  // b:a reports again: the hold lapses and it can come back.
  const later = [{ ...rows[0], since: 300 }, rows[1]];
  assert.deepEqual(holdLeads(held, later), {});
  assert.equal(planSlot({ slot: null, rows: later, held: holdLeads(held, later) }).pull, "b:a");
});

test("a PR waiting on someone else's review is not a need, and its section parses", async () => {
  const { reviewByRun } = await import("../tui/board-model.js");
  const text = "# State\n\n## For you\n\n## Waiting on review\n- #20609 Valkey idempotency — Platform team, required [U1]\n\n## Units\n";
  const review = reviewByRun([{ run: "2026-12-01-idem", text }]);
  assert.deepEqual(review["2026-12-01-idem"], [{ unit: "U1", ask: "#20609 Valkey idempotency — Platform team, required", pr: "20609", url: null }]);
  const [row] = boardRows([{ run: "2026-12-01-idem", short: "idem", block: "b:1", agent: null }], {}, review);
  assert.equal(row.review.length, 1);
  assert.equal(needsYou({ ...row, state: "turn" }), false);
});
