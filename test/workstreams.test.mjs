import { test } from "node:test";
import assert from "node:assert/strict";
import { readArgs, defaultRepo, settingsOrg, orchestratePrompt, standingStep } from "../tui/lib/workstreams.js";
import { collect, chase, group, answered } from "../tui/pad-model.js";
import { forYouByRun, reviewByRun } from "../tui/board-model.js";

test("the default repository comes from WS_REPO, then settings.json, else there is none", () => {
  assert.equal(defaultRepo({ WS_REPO: "/a" }, '{"repo":"/b"}'), "/a");
  assert.equal(defaultRepo({}, '{"repo":"/b"}'), "/b");
  assert.equal(defaultRepo({}, ""), null);
  assert.equal(defaultRepo({}, "{not json"), null);
});

test("the org whose PRs the pad lists comes from settings.json, else there is none", () => {
  assert.equal(settingsOrg('{"repo":"/b","org":"acme"}'), "acme");
  assert.equal(settingsOrg('{"repo":"/b"}'), null);
  assert.equal(settingsOrg("{not json"), null);
});

test("readArgs keeps words apart from options and their values", () => {
  assert.deepEqual(readArgs(["fix", "--repo", "/x", "the", "--mini", "button"], { values: ["--repo"], flags: ["--mini"] }),
    { words: "fix the button", opts: { repo: "/x", mini: true } });
});

test("a mini run's prompt says mini once", () => {
  assert.equal(orchestratePrompt("fix it"), "/orchestrate fix it");
  assert.equal(orchestratePrompt("fix it", true), "/orchestrate mini fix it");
  assert.equal(orchestratePrompt("mini fix it", true), "/orchestrate mini fix it");
  assert.equal(orchestratePrompt("/orchestrate resume x", true), "/orchestrate resume x");
});

test("a promotion or review request: one session at a time, a fresh one once the last is closed", () => {
  assert.equal(standingStep({}), "start");
  assert.equal(standingStep({ session: {}, text: "# State", claude: true }), "send");
  assert.equal(standingStep({ session: {}, text: "# State", claude: false }), "stuck");
  assert.equal(standingStep({ session: {}, text: "**Closed:** done", claude: true }), "restart");
});

// The promote session keeps the same state.md a run does, so the pad shows its order and holds.
test("the pad offers only the promotion that is next, even when a later one is approved", () => {
  const run = { run: "promote", mtime: Date.now() / 1000, text: `# State
**Rex session:** promote (session:01aa) · lead block:01bb

## For you
- Merge #901 api — first; check is clean [P1 @abc1234]

## Waiting on others
- #902 web — after #901 is live in prod [P2]
- worker — hold until web with #880 is live in prod [H1]
` };
  const got = collect({ runs: [{ run: "promote" }], forYou: forYouByRun([run]), review: reviewByRun([run]),
    verdicts: { "promote#901": { state: "merge", head: "abc1234ff" }, "promote#902": { state: "merge", head: "ffff" } },
    promos: [{ pr: 901, what: "api", state: "approved", approvedBy: ["x"] }, { pr: 902, what: "web", state: "approved", approvedBy: ["x"] }] });
  assert.deepEqual(got.items.map((x) => x.pr), ["901"]);
  assert.equal(got.items[0].run, "promote");
  assert.match(got.items[0].text, /^Merge #901/);
  assert.equal(got.waiting.length, 2);
  assert.match(got.waiting[0].text, /after #901 is live/);
});

test("a hold stays when the PR it waits for merges: merged isn't live in prod", () => {
  const run = { run: "promote", mtime: Date.now() / 1000, text: "## Waiting on others\n- worker — hold until web with #880 is live in prod [H1]\n" };
  const got = collect({ runs: [{ run: "promote" }], review: reviewByRun([run]), verdicts: { "promote#880": { state: "merged" } } });
  assert.deepEqual(got.waiting.map((x) => x.text), ["worker — hold until web with #880 is live in prod"]);
});

// The reviews session: each PR keeps its own number, and one waiting on its author says so.
test("reviews keep a number each, even when there are several", () => {
  const run = { run: "reviews", mtime: Date.now() / 1000, text: `## For you
- Review #911 Faster search by kim — I'd approve and post 1 [R911]
- Review #912 New picker by lee — I'd comment with 1 and 2 [R912]
` };
  const got = collect({ runs: [{ run: "reviews", state: "/r/state.md" }], forYou: forYouByRun([run]),
    verdicts: { "reviews#911": { state: "merge", author: "kim" }, "reviews#912": { state: "blocked", author: "lee", why: "needs api review" } }, me: "me" });
  const { items } = group(got.items);
  assert.deepEqual(items.map((x) => [x.kind, x.tag, x.text, x.advice]), [
    ["do", "R911", "Review #911 Faster search by kim", "I'd approve and post 1 [R911]"],
    ["do", "R912", "Review #912 New picker by lee", "I'd comment with 1 and 2 [R912]"]]);
});

test("a reviewed PR waiting on its author is never shown as a review to chase", () => {
  const run = { run: "reviews", mtime: Date.now() / 1000, text: `## Waiting on others
- #913 Fix approval copy — waits on kim's changes, posted 3 Dec [R913]
` };
  for (const state of ["merge", "checks", "blocked"]) {
    const got = collect({ runs: [{ run: "reviews" }], review: reviewByRun([run]), verdicts: { "reviews#913": { state, author: "kim", why: "needs api review" } }, me: "me" });
    assert.deepEqual(got.items, []);
    const c = chase(got);
    assert.equal(c.chase.length, 0);
    assert.match(c.waiting[0].text, /^#913 Fix approval copy — waits on kim's changes/);
  }
});

// An approval says someone looked at a promotion, not that it is safe: the session's line decides.
const promoPad = (text, o = {}) => {
  const run = { run: "promote", mtime: Date.now() / 1000, text };
  return collect({ runs: [{ run: "promote", state: "/p/state.md" }], forYou: forYouByRun([run]), review: reviewByRun([run]), me: "me",
    promos: [{ pr: 921, what: "api", state: "approved", approvedBy: ["kim"] }], ...o });
};
test("an approved promotion isn't offered while its session says not to merge it, or is changing it", () => {
  const no = promoPad("## For you\n- Don't merge #921 yet: it breaks sign-in. Move it to the build before? — I'd do that [P3]\n");
  assert.deepEqual(no.items.map((x) => [x.kind, x.tag]), [["decide", "P3"]]);
  const changing = promoPad("## For you\n", { asked: { promote: ["Move #921 to the build before — switching it now [P3]"] } });
  assert.deepEqual(changing.items, []);
  assert.equal(changing.working.length, 1);
});

test("an approved promotion nobody checked waits for the promote session; with none open, GitHub's rules decide", () => {
  const got = promoPad("## For you\n");
  assert.deepEqual(got.items, []);
  assert.match(got.waiting[0].text, /#921 api — approved, but the promote session hasn't checked it/);
  const alone = (v) => collect({ promos: [{ pr: 921, what: "api", state: "approved", approvedBy: ["kim"] }], verdicts: v });
  assert.match(alone({ "promo#921": { state: "blocked", why: "needs 1 more approval" } }).waiting[0].text, /needs 1 more approval/);
  assert.equal(alone({ "promo#921": { state: "merge" } }).items[0].kind, "promo");
});

test("Approve #N stays yours until you approved, then waits for the others", () => {
  const line = "## For you\n- Approve #921 api to prod — check is clean [P3 @abc1234]\n";
  const two = promoPad(line + "- Decide the order? [P4]\n- Read the report [P5]\n", { verdicts: { "promote#921": { state: "blocked", why: "needs 1 more approval", author: "bot", head: "abc1234ff", approved: ["kim"] } } });
  const own = group(two.items).items.find((x) => x.pr === "921");
  assert.deepEqual([own.parts, own.why], [undefined, "needs 1 more approval"]);
  const v = (approved, head = "abc1234ff") => ({ verdicts: { "promote#921": { state: "blocked", why: "needs 1 more approval", author: "bot", head, approved } } });
  assert.deepEqual(promoPad(line, v(["kim"])).items.map((x) => [x.kind, x.text, x.head]), [["do", "Approve #921 api to prod", "abc1234ff"]]);
  assert.deepEqual(promoPad(line, v(["me"])).items, []);
  assert.match(promoPad(line, v(["kim"], "fff")).waiting[0].text, /changed since it was checked/);
});

test("approving a promotion after answering its question isn't the question asked again", () => {
  const x = { key: "pr:921", alias: "t:promote:P3", kind: "do", text: "Approve #921 api to prod", why: "needs 1 more api review" };
  const at = new Date().toISOString();
  const q = answered([x], { "t:promote:P3": { answer: "yes", at, text: "Don't merge #921 yet: use the build before?" } });
  assert.deepEqual([q.items, q.sent, q.marks], [[x], [], {}]);
  assert.equal(answered([x], { "pr:921": { answer: "done", at, text: x.text } }).sent.length, 1);
});

// A lead names the reviewers, not the word "review". GitHub says whose review was asked for.
const stackPad = (line, states, o = {}) => {
  const run = { run: "parity", mtime: Date.now() / 1000, text: `## Waiting on others\n- ${line}\n` };
  const v = (state) => ({ state, author: "me", approved: [], asked: ["kimlee8", "robin-x", "ui", "ticketing"], why: state === "blocked" ? "stacked on #1" : "" });
  const got = collect({ runs: [{ run: "parity" }], review: reviewByRun([run]), me: "me", verdicts: Object.fromEntries(Object.entries(states).map(([n, s]) => [`parity#${n}`, v(s)])), ...o });
  return { ...got, ...chase(got) };
};
const STACK = "#931 (evals for replies), then #932 (the tools), then #933 (the skill) wait on Kim or Robin; #932 also waits on Ticketing; all requested [S3]";
test("a stack waiting on named reviewers is offered when GitHub lets you merge its bottom PR", () => {
  const got = stackPad(STACK, { 931: "merge", 932: "blocked", 933: "blocked" });
  assert.deepEqual(got.items.map((x) => [x.kind, x.text, x.why]), [["merge", "Merge #931 (evals for replies)", "GitHub lets you merge it without waiting for the review; then #932, #933 above it"]]);
  // Ticketing was asked on #932 only: that clause says nothing about #931.
  const only = { verdicts: { "parity#931": { state: "merge", author: "me", approved: [], asked: ["kimlee8", "robin-x"] } } };
  const teams = { verdicts: { "parity#931": { ...only.verdicts["parity#931"], asked: ["ui", "ticketing"] } } };
  assert.equal(stackPad(STACK, {}, only).items[0]?.pr, "931");
  const named = stackPad("#931 waits on the UI and Ticketing teams' review (invitations); #932 above it waits on Kim [G2]", {}, teams).items;
  assert.equal(named[0]?.text, "Merge #931 (invitations)");
  assert.equal(stackPad("#931 waits on the UI and Ticketing teams' review (invitations); #932 above it waits on Kim [G2]", { 931: "merge" }).items.length, 1);
});
test("when the bottom of a stack merges, the line moves to the next PR instead of vanishing", () => {
  const got = stackPad(STACK, { 931: "merged", 932: "merge", 933: "blocked" });
  assert.equal(got.items[0].text, "Merge #932 (the tools)");
  assert.match(got.items[0].why, /then #933 above it/);
  assert.deepEqual(stackPad(STACK, { 931: "merged", 932: "merged", 933: "merged" }).waiting, []);
});
test("a stack GitHub won't let you merge is a review to chase", () => {
  const got = stackPad(STACK, { 931: "blocked" });
  assert.deepEqual([got.items.length, got.waiting.length, got.chase.map((x) => x.pr)], [0, 0, ["931"]]);
});
test("a wait on a person who isn't a reviewer, a punt and a PR still being checked are not offered or chased", () => {
  for (const line of ["#931 waits on Sean confirming the calendar [G7]", "#931 (approvals) — punted by you; waits on review; do not merge even though it's approved [U3]", "#931 is being rechecked; waits on Kim [S1]"]) {
    const got = stackPad(line, { 931: "merge" });
    assert.deepEqual([got.items.length, got.chase.length, got.waiting.length], [0, 0, 1], line);
  }
});
test("a line about a deploy stays when the PR it mentions has merged", () => {
  assert.equal(stackPad("gateway with #931 live in prod — promote session [P1]", { 931: "merged" }).waiting.length, 1);
});
