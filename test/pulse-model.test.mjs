// node --test test/pulse-model.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { roleOf, agentState, doingFrom, agentRows, statusChanges, timeline, sliceOf, medianWait, runEvents, prEvents, agentEvents, mergedToday, layout } from "../tui/pulse-model.js";

const row = { run: "2026-12-07-x", short: "x", block: "L", session_id: "S", state: "working", forYou: [], punted: false };
const ag = (address, state, extra = {}) => ({ address, space: "S", title: "", windowLabel: "", records: [{ state, updated_at: new Date(0).toISOString() }], ...extra });

test("roles: lead, title suffix, else window label", () => {
  assert.equal(roleOf(ag("L", "working"), row), "lead");
  assert.equal(roleOf(ag("A", "working", { title: "2026-12-07-x-u3" }), row), "u3");
  assert.equal(roleOf(ag("B", "working", { title: "something", windowLabel: "verifier" }), row), "verifier");
});

test("state: blocked waits, a lead with things for you waits, punted doesn't", () => {
  assert.equal(agentState(ag("A", "blocked"), row), "wait");
  assert.equal(agentState(ag("A", "working"), row), "work");
  assert.equal(agentState(ag("A", "done"), row), "idle");
  assert.equal(agentState(ag("L", "done"), { ...row, forYou: [{ ask: "x" }] }), "wait");
  assert.equal(agentState(ag("L", "done"), { ...row, forYou: [{ ask: "x" }], punted: true }), "idle");
});

test("doingFrom reads the last action line, else the recap", () => {
  assert.equal(doingFrom("⏺ Reading files\n⏺ Bash(npm test)\n  ⎿  running\n✻ Flummoxing… (4m · ↓ 2k tokens)\n\n❯ \n"), "Bash npm test");
  assert.equal(doingFrom("⏺ I've applied the rule update.\n✻ Baking…\n❯ "), "I've applied the rule update.");
  assert.equal(doingFrom("※ recap: Fixed the parser (turn off recaps in /config)\n❯ "), "Fixed the parser");
  assert.equal(doingFrom("nothing here"), "");
});

test("agentRows: waiting first, then working, lead before workers", () => {
  const out = agentRows([row], [ag("A", "working", { title: "2026-12-07-x-u1" }), ag("L", "working"), ag("B", "blocked", { title: "2026-12-07-x-u2" }), { ...ag("Z", "working"), space: "other" }]);
  assert.deepEqual(out.map((a) => `${a.role}:${a.state}`), ["u2:wait", "lead:work", "u1:work"]);
});

test("statusChanges logs changes and departures once", () => {
  const a = [{ block: "A", run: "r", role: "u1", state: "work" }];
  const one = statusChanges({}, a, 1);
  assert.equal(one.lines.length, 1);
  assert.equal(statusChanges(one.last, a, 2).lines.length, 0);
  const gone = statusChanges(one.last, [], 3);
  assert.deepEqual(gone.lines.map((l) => l.state), ["gone"]);
});

test("timeline: worst state per slice, nothing before the first record or after gone", () => {
  const H = 3600_000, now = 10 * H;
  const log = [
    { at: now - 90 * 60_000, block: "A", run: "r", state: "work" },
    { at: now - 61 * 60_000, block: "B", run: "r", state: "wait" },
    { at: now - 59 * 60_000, block: "B", run: "r", state: "idle" },
    { at: now - 30 * 60_000, block: "A", run: "r", state: "gone" },
  ];
  const t = timeline(log, ["r", "empty"], now, 4, 2 * H)["r"]; // 30-minute slices
  assert.deepEqual(t, [null, "wait", "wait", "idle"]); // B still waits for the first minute of slice 2
  assert.deepEqual(timeline(log, ["empty"], now, 4, 2 * H).empty, [null, null, null, null]);
  assert.equal(sliceOf(now - 1, now, 4, 2 * H), 3);
  assert.equal(sliceOf(now - 3 * H, now, 4, 2 * H), -1);
});

test("medianWait: today's lead waits, open waits count up to now", () => {
  const day = new Date(2026, 11, 8, 12).getTime();
  const log = [
    { at: day, block: "L", role: "lead", state: "wait" }, { at: day + 60_000, block: "L", role: "lead", state: "work" },
    { at: day + 120_000, block: "L", role: "lead", state: "wait" }, { at: day + 420_000, block: "L", role: "lead", state: "idle" },
    { at: day, block: "W", role: "u1", state: "wait" }, // a worker: not counted
    { at: day + 500_000, block: "M", role: "lead", state: "wait" },
  ];
  assert.equal(medianWait(log, day + 600_000), 100_000); // waits 60s, 300s, 100s (open)
  assert.equal(medianWait([], day), null);
});

test("runEvents: no baseline gives nothing; a new PR number is 'opened'", () => {
  const before = { units: { U1: { name: "U1 a", word: "working", rest: "", stage: "build", verified: "", pr: null } }, todo: [] };
  const after = { units: { U1: { name: "U1 a", word: "working", rest: "", stage: "build", verified: "", pr: "42" } }, todo: [] };
  assert.deepEqual(runEvents("r", null, after, 1), []);
  const ev = runEvents("r", before, after, 1);
  assert.deepEqual(ev.map((e) => [e.kind, e.text]), [["opened", "U1 opened #42"]]);
  const merged = runEvents("r", after, { ...after, units: { U1: { ...after.units.U1, word: "merged" } } }, 2);
  assert.equal(merged[0].kind, "merged");
});

test("prEvents: checks starting to fail, becoming mergeable, merging", () => {
  const ev = prEvents({ 1: { state: "checks", why: "checks running" }, 2: { state: "blocked", why: "needs x review" }, 3: { state: "merge" } },
    { 1: { state: "blocked", why: "2 checks failing" }, 2: { state: "merge", why: "you can merge" }, 3: { state: "merged" }, 4: { state: "merge" } }, 5, () => "r");
  assert.deepEqual(ev.map((e) => e.text), ["#1 2 checks failing", "#2 is yours to merge", "#3 merged"]);
});

test("agentEvents: a worker finishing and anyone starting to wait", () => {
  const ev = agentEvents({ A: "work", B: "work", L: "work" }, [{ block: "A", run: "r", role: "u1", state: "idle" }, { block: "B", run: "r", role: "u2", state: "wait" }, { block: "L", run: "r", role: "lead", state: "idle" }], 1);
  assert.deepEqual(ev.map((e) => e.text), ["u1 finished", "u2 is waiting on you"]);
});

test("mergedToday counts each PR once", () => {
  const now = new Date(2026, 11, 8, 12).getTime();
  assert.equal(mergedToday([{ at: now, kind: "merged", run: "r", pr: "1" }, { at: now, kind: "merged", run: "r", pr: "1" }, { at: now - 86400_000, kind: "merged", run: "r", pr: "2" }], now), 1);
});

test("layout: sections in order, feed shrinks first, nothing when there's no room", () => {
  assert.deepEqual(layout({ agents: 2, timeline: 2, prs: 2, feed: 20 }, 20), { agents: 2, timeline: 2, prs: 2, feed: 8 });
  assert.deepEqual(layout({ agents: 2, timeline: 2, prs: 2, feed: 20 }, 8), { agents: 2, timeline: 2, prs: 0, feed: 0 });
  assert.deepEqual(layout({ agents: 10, timeline: 0, prs: 0, feed: 0 }, 40), { agents: 10, timeline: 0, prs: 0, feed: 0 }); // room left: no cap
  assert.deepEqual(layout({ agents: 10, timeline: 0, prs: 0, feed: 30 }, 20), { agents: 6, timeline: 0, prs: 0, feed: 10 });
});

test("a 'working' record with no running turn on screen is idle; titles give roles", () => {
  assert.equal(agentState(ag("A", "working"), row, false), "idle");
  assert.equal(agentState(ag("A", "working"), row, undefined), "work");
  assert.equal(roleOf(ag("A", "working", { title: "2026-12-03-abc-1-W1a" }), { ...row, run: "2026-12-03-abc-1-docs" }), "W1a");
});
