import { test } from "node:test";
import assert from "node:assert/strict";
import { readArgs, orchestratePrompt, standingStep } from "../tui/lib/workstreams.js";
import { collect, chase, group } from "../tui/pad-model.js";
import { forYouByRun, reviewByRun } from "../tui/board-model.js";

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
