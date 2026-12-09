import { test } from "node:test";
import assert from "node:assert/strict";
import { rexSession, findLeads, boardRows, planSlots, holdLeads, promptText, lastReply, needsYou, GRACE_MS } from "../tui/workstation-model.js";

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

test("planSlots brings in every lead that needs you, up to the cap", () => {
  const rows = [row("a", "working"), row("b", "ask"), row("c", "perm"), row("d", "ask"), row("e", "ask")];
  const p = planSlots({ rows });
  assert.deepEqual(p.pull, ["b", "c", "d"]);
  assert.deepEqual(p.slots.map((s) => s.block), ["b", "c", "d"]);
  assert.deepEqual(planSlots({ rows: [row("a", "working")] }), { send: [], pull: [], slots: [] });
});

test("planSlots sends an answered lead home after the grace period, leaving the column empty", () => {
  const rows = [row("a", "working")];
  let p = planSlots({ slots: [{ block: "a" }], rows, now: 1000 });
  assert.deepEqual([p.send, p.slots[0].leftAt], [[], 1000]);
  p = planSlots({ slots: p.slots, rows, now: 1000 + GRACE_MS });
  assert.deepEqual([p.send, p.slots], [["a"], []]);
});

test("planSlots never sends a lead home while you are typing in it, or while it still needs you", () => {
  const rows = [row("a", "working"), row("b", "ask")];
  let p = planSlots({ slots: [{ block: "a", leftAt: 0 }, { block: "b", leftAt: 5 }], rows, typing: { a: true }, now: 10 * GRACE_MS });
  assert.deepEqual(p.send, []);
  assert.deepEqual(p.slots.map((s) => [s.block, s.leftAt]), [["a", undefined], ["b", undefined]]);
});

test("a lead you brought in stays a minute, or while you type in it, then leaves", async () => {
  const { MANUAL_GRACE_MS } = await import("../tui/workstation-model.js");
  const p = planSlots({ slots: [{ block: "a", manual: true, leftAt: 0 }], rows: [row("a", "working")], now: MANUAL_GRACE_MS - 1 });
  assert.deepEqual(p.send, []);
  assert.deepEqual(planSlots({ slots: p.slots, rows: [row("a", "working")], now: MANUAL_GRACE_MS }).send, ["a"]);
  assert.deepEqual(planSlots({ slots: p.slots, rows: [row("a", "working")], typing: { a: true }, now: 10 * MANUAL_GRACE_MS }).send, []);
  const asked = planSlots({ slots: p.slots, rows: [row("a", "ask")], now: 10 * GRACE_MS });
  assert.equal(asked.slots[0].manual, undefined);
});

test("focus alone holds a lead only while it works on what you asked, then a minute more", async () => {
  const { FOCUS_GRACE_MS } = await import("../tui/workstation-model.js");
  // You asked it something from its pane: it's working, focused, prompt empty. It stays.
  let p = planSlots({ slots: [{ block: "a", leftAt: 0 }], rows: [row("a", "working")], focused: { a: true }, now: 10 * FOCUS_GRACE_MS });
  assert.deepEqual([p.send, p.slots[0].leftAt], [[], undefined]);
  // It answered and needs nothing. Focus stays there (Rex doesn't move it), but it still leaves.
  const done = 20 * FOCUS_GRACE_MS;
  p = planSlots({ slots: p.slots, rows: [row("a", "turn")], focused: { a: true }, now: done });
  assert.deepEqual(p.send, []);
  p = planSlots({ slots: p.slots, rows: [row("a", "turn")], focused: { a: true }, now: done + FOCUS_GRACE_MS - 1 });
  assert.deepEqual(p.send, []);
  assert.deepEqual(planSlots({ slots: p.slots, rows: [row("a", "turn")], focused: { a: true }, now: done + FOCUS_GRACE_MS }).send, ["a"]);
  // Text in its prompt still holds it for as long as it's there.
  assert.deepEqual(planSlots({ slots: p.slots, rows: [row("a", "turn")], typing: { a: true }, focused: { a: true }, now: done * 10 }).send, []);
});

test("planSlots frees a slot whose lead's pane or run is gone", () => {
  const p = planSlots({ slots: [{ block: "a" }], rows: [row("b", "ask")] });
  assert.deepEqual([p.send, p.pull], [["a"], ["b"]]);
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
  assert.deepEqual(held, { "b:a": "q:100" });
  assert.deepEqual(planSlots({ rows, held }).pull, ["b:b"]);
  const later = [{ ...rows[0], since: 300 }, rows[1]];
  assert.deepEqual(holdLeads(held, later), {});
  assert.deepEqual(planSlots({ rows: later, held: holdLeads(held, later) }).pull, ["b:a", "b:b"]);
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

test("a lead with something for you needs you even while a worker's message has it working", () => {
  const item = [{ key: "f:Run the sign-in check" }];
  const rows = [{ block: "b:w", state: "working", since: 100, forYou: item }];
  assert.equal(needsYou(rows[0]), true);
  assert.deepEqual(planSlots({ rows }).pull, ["b:w"]);
  const held = holdLeads({}, rows, "b:w");
  const later = [{ ...rows[0], state: "turn", since: 500 }];
  assert.deepEqual(planSlots({ rows: later, held: holdLeads(held, later) }).pull, []);
  const changed = [{ ...later[0], forYou: [...item, { key: "f:Merge #1" }] }];
  assert.deepEqual(planSlots({ rows: changed, held: holdLeads(held, changed) }).pull, ["b:w"]);
  assert.equal(needsYou({ ...rows[0], state: "gone" }), false);
});

test("prLists: PRs ready for you and PRs in review, with the verb and number taken off", async () => {
  const { prLists } = await import("../tui/workstation-model.js");
  const rows = [
    { run: "r1", short: "cli", block: "b1", forYou: [{ pr: "21539", ask: "Merge #21539 — CLI Docker image", unit: "U6" }, { pr: null, ask: "Run the push" }], review: [] },
    { run: "r2", short: "idem", block: "b2", forYou: [], review: [{ pr: "20609", ask: "#20609 Valkey idempotency — Platform (not requested yet)", unit: "U1", url: null }] },
  ];
  const { ready, review } = prLists(rows);
  assert.deepEqual(ready.map((x) => [x.pr, x.what, x.short]), [["21539", "CLI Docker image", "cli"]]);
  assert.deepEqual(review.map((x) => [x.pr, x.what, x.notRequested]), [["20609", "Valkey idempotency — Platform", true]]);
});

test("a punted run stays on the board but never needs you, sinks, and isn't pulled into a slot", async () => {
  const { prLists } = await import("../tui/workstation-model.js");
  const leads = [
    { run: "r-low", short: "low", block: "a", agent: agent("a", [rec("blocked", { kind: "question", t: 1 })]) },
    { run: "r-other", short: "other", block: "b", agent: agent("b", [rec("working")]) },
  ];
  const forYou = { "r-low": [{ key: "merge", pr: "#1", ask: "Merge #1" }] };
  const rows = boardRows(leads, forYou, {}, new Set(["r-low"]));
  assert.deepEqual(rows.map((r) => [r.short, r.punted]), [["other", false], ["low", true]]);
  assert.equal(needsYou(rows[1]), false);
  // It's still asking and still has a PR for you, but nothing pulls it in or lists it as ready.
  assert.deepEqual(planSlots({ slots: [], rows }).pull, []);
  assert.deepEqual(prLists(rows).ready, []);
  // Unpunted, it needs you again.
  const back = boardRows(leads, forYou, {}, new Set());
  assert.equal(needsYou(back[0]), true);
  assert.deepEqual(planSlots({ slots: [], rows: back }).pull, ["a"]);
});

test("a focused lead whose turn ended leaves, even while a background task keeps it 'working'", async () => {
  const { FOCUS_GRACE_MS, turnRunning } = await import("../tui/workstation-model.js");
  const rows = [row("a", "working")]; // Claude's status stays working while a monitor runs
  let p = planSlots({ slots: [{ block: "a" }], rows, focused: { a: true }, busy: { a: false }, now: 1000 });
  assert.deepEqual(p.send, []);
  assert.deepEqual(planSlots({ slots: p.slots, rows, focused: { a: true }, busy: { a: false }, now: 1000 + FOCUS_GRACE_MS }).send, ["a"]);
  // Mid-turn it stays.
  assert.deepEqual(planSlots({ slots: p.slots, rows, focused: { a: true }, busy: { a: true }, now: 10 * FOCUS_GRACE_MS }).send, []);
  // The footer tells the two apart.
  assert.equal(turnRunning("…\n❯ \n  ⏵⏵ auto mode on · 1 monitor · ← 7 agents\n\n"), false);
  assert.equal(turnRunning("✻ Thinking…\n❯ \n  ⏵⏵ auto mode on · esc to interrupt · ← 7 agents\n"), true);
});

test("prSections: GitHub's verdict overrides the run's list; merged PRs drop off", async () => {
  const { prSections } = await import("../tui/workstation-model.js");
  const prs = {
    ready: [{ kind: "ready", pr: "1", run: "a" }, { kind: "ready", pr: "2", run: "a" }, { kind: "ready", pr: "5", run: "a" }],
    review: [{ kind: "review", pr: "3", run: "b" }, { kind: "review", pr: "4", run: "b" }, { kind: "review", pr: "1", run: "a" }],
  };
  const v = { 2: { state: "blocked", why: "needs engineering review" }, 3: { state: "merge" }, 5: { state: "merged" } };
  const s = prSections(prs, v);
  assert.deepEqual(s.mine.map((x) => x.pr), ["1", "3"]);
  assert.deepEqual(s.blocked.map((x) => x.pr), ["2", "4"]);
  assert.equal(s.mine[1].kind, "ready");
});

test("prSections leaves out PRs listed elsewhere (promotions)", async () => {
  const { prSections } = await import("../tui/workstation-model.js");
  const prs = { ready: [{ pr: 1, run: "r" }], review: [{ pr: 2, run: "r" }] };
  const s = prSections(prs, {}, new Set([1]));
  assert.deepEqual([s.mine.map((x) => x.pr), s.blocked.map((x) => x.pr)], [[], [2]]);
});

test("planSlots: a punted lead leaves its slot at once, unless you're typing in it", async () => {
  const { planSlots } = await import("../tui/workstation-model.js");
  const row = { block: "b1", state: "turn", forYou: [{ key: "x" }], punted: true };
  assert.deepEqual(planSlots({ slots: [{ block: "b1" }], rows: [row] }).send, ["b1"]);
  assert.deepEqual(planSlots({ slots: [{ block: "b1" }], rows: [row], typing: { b1: true } }).send, []);
});

test("runProgress: merged or done units out of all but dropped", async () => {
  const { runProgress } = await import("../tui/workstation-model.js");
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

test("stateLag: the pane moved on but state.md didn't", async () => {
  const { stateLag } = await import("../tui/workstation-model.js");
  const now = 10 * 3600_000, h = 3600_000;
  const row = (stateAt, since, extra = {}) => ({ stateAt, since, state: "turn", ...extra });
  assert.equal(stateLag(row(now - 4 * h, now - h), now), 4 * h);        // replied 3h after the last update
  assert.equal(stateLag(row(now - 4 * h, now - 4 * h + 60_000), now), 0); // replied right after updating
  assert.equal(stateLag(row(now - 40 * 60_000, now - 1000), now), 0);     // state.md under an hour old
  assert.equal(stateLag(row(now - 4 * h, now - h, { punted: true }), now), 0);
  assert.equal(stateLag(row(now - 4 * h, now - h, { state: "working" }), now), 0);
});
