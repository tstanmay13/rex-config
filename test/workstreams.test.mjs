import { test } from "node:test";
import assert from "node:assert/strict";
import { readArgs, orchestratePrompt, promoteStep } from "../tui/lib/workstreams.js";
import { collect } from "../tui/pad-model.js";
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

test("a promotion request: one promote session at a time, a fresh one once the last is closed", () => {
  assert.equal(promoteStep({}), "start");
  assert.equal(promoteStep({ session: {}, text: "# State", claude: true }), "send");
  assert.equal(promoteStep({ session: {}, text: "# State", claude: false }), "stuck");
  assert.equal(promoteStep({ session: {}, text: "**Closed:** done", claude: true }), "restart");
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
