// node --test test/board-model.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRunView, forYouByRun, recordActivity, computeFlags, unitLabel, ago, short } from "../tui/board-model.js";

const STATE = `# State

## For you
- Approve and merge #101 — callback page [U2]
- Paste the runner launch line [U1,U2,U3]

## Units
| unit | stage | status | PR | branch | implementer | verifier | runner | worktree | tip | verified tip | final-review tip | last checked |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| U1 setup-flow | verify | waiting: PR 3 after U3 push | | me/setup-flow | impl-u1 | verifier | C1 | /tmp/wt1 | | | | 2026-12-04 |
| U2 callback-page | merge | ready: checks green, verifier approved | #101 | me/callback-page | impl-u2 | verifier | C1 | /tmp/wt2 | abc1234 | abc1234 | | 2026-12-04 |
| U3 help-menu | fix | needs-you: force push denied | #102 | me/help-menu | impl-u3 | verifier | C1 | /tmp/wt3 | | | | 2026-12-04 |
| U4 my-work | build | working: implementing | | | | | | | | | | 2026-12-04 |
| U5 deploy | done | merged: 1a2b3c4 | #103 | me/deploy | impl-u5 | verifier | | /tmp/wt5 | | | | 2026-12-04 |

## Workers
| worker | role | session | worktree | units | status |
|---|---|---|---|---|---|
| impl-u1 | implementer | [414a39] | /tmp/wt1 | U1 | working: implementing |
| impl-u2 | implementer | [83d69a] | /tmp/wt2 | U2 | working: pushing |
| verifier | verifier | [d80fd3] | /tmp/wt-v | U1,U2,U3 | working: verifying U2 |
`;

const CLOSED_STATE = `# State
**Closed:** 2026-12-05

## Units
| unit | stage | status | PR |
|---|---|---|---|
| A1 thing | done | merged: abc | #100 |
`;

test("buildRunView extracts rows with correct fields", () => {
  const run = { run: "2026-12-04-cli-feedback", path: "/tmp/r", mtime: Date.now() / 1000, text: STATE };
  const v = buildRunView(run);
  assert.equal(v.run, "2026-12-04-cli-feedback");
  assert.equal(v.closed, false);
  assert.equal(v.ask, null); // no **Needs you:** line
  assert.equal(v.rows.length, 5);

  // U1: waiting
  assert.equal(v.rows[0].tag, "U1");
  assert.equal(v.rows[0].name, "setup-flow");
  assert.equal(v.rows[0].word, "waiting");
  assert.equal(v.rows[0].group, "waiting");
  assert.equal(v.rows[0].stage, "verify");
  assert.equal(v.rows[0].branch, "me/setup-flow");

  // U2: ready -> merge group
  assert.equal(v.rows[1].tag, "U2");
  assert.equal(v.rows[1].word, "ready");
  assert.equal(v.rows[1].group, "merge");
  assert.equal(v.rows[1].pr, "101");

  // U3: needs-you -> fix group (stage is fix)
  assert.equal(v.rows[2].word, "needs-you");
  assert.equal(v.rows[2].group, "fix");

  // U4: working -> build group (stage is build)
  assert.equal(v.rows[3].word, "working");
  assert.equal(v.rows[3].group, "build");

  // U5: merged -> done group
  assert.equal(v.rows[4].word, "merged");
  assert.equal(v.rows[4].group, "done");

  // workers
  assert.equal(v.workers.length, 3);
  assert.equal(v.workers[0].name, "impl-u1");
});

test("buildRunView detects closed run", () => {
  const run = { run: "closed", path: "/tmp/c", mtime: 0, text: CLOSED_STATE };
  const v = buildRunView(run);
  assert.equal(v.closed, true);
  assert.equal(v.rows.length, 1);
  assert.equal(v.rows[0].word, "merged");
});

test("forYouByRun returns items from ## For you section", () => {
  const now = Date.now() / 1000;
  const runs = [
    { run: "2026-12-04-cli-feedback", path: "/tmp/r", mtime: now, text: STATE },
    { run: "closed-run", path: "/tmp/c", mtime: now, text: CLOSED_STATE },
  ];
  const byRun = forYouByRun(runs);
  // The open run has 2 For-you items
  assert.equal(byRun["2026-12-04-cli-feedback"].length, 2);
  assert.equal(byRun["2026-12-04-cli-feedback"][0].word, "ready"); // "Approve and merge" is ready
  assert.equal(byRun["2026-12-04-cli-feedback"][0].pr, "101");
  // Closed run is excluded
  assert.equal(byRun["closed-run"], undefined);
});

test("forYouByRun skips old runs", () => {
  const old = Date.now() / 1000 - 15 * 86400; // 15 days ago
  const runs = [{ run: "old", path: "/tmp/o", mtime: old, text: STATE }];
  assert.deepEqual(forYouByRun(runs), {});
});

test("recordActivity builds activity store", () => {
  const now = Date.now() / 1000;
  const runs = [{ run: "r", path: "/tmp/r", mtime: now, text: STATE }];
  let store = recordActivity({}, runs);
  assert.ok(store.r);
  assert.ok(store.r.snap);
  assert.deepEqual(store.r.events, []); // baseline

  // Change U2 to merged
  const text2 = STATE.replace(
    "| U2 callback-page | merge | ready: checks green, verifier approved |",
    "| U2 callback-page | done | merged: 1a2b3c4 |"
  );
  store = recordActivity(store, [{ run: "r", path: "/tmp/r", mtime: now, text: text2 }]);
  assert.ok(store.r.events.length > 0);
  assert.equal(store.r.events[0].kind, "merged");
});

test("computeFlags counts ready and need", () => {
  const byRun = {
    "run-a": [
      { word: "ready", key: "1" },
      { word: "ready", key: "2" },
      { word: "needs-you", key: "3" },
    ],
    "run-b": [
      { word: "needs-you", key: "4" },
    ],
  };
  const flags = computeFlags(byRun);
  assert.deepEqual(flags["run-a"], { run: "run-a", ready: 2, need: 1 });
  assert.deepEqual(flags["run-b"], { run: "run-b", ready: 0, need: 1 });
});

test("unitLabel parses tag and name", () => {
  assert.deepEqual(unitLabel("U2 callback-page"), { tag: "U2", name: "callback-page" });
  assert.deepEqual(unitLabel("A10 long-name"), { tag: "A10", name: "long-name" });
  assert.deepEqual(unitLabel("plain name"), { tag: "", name: "plain name" });
  assert.deepEqual(unitLabel(null), { tag: "", name: "" });
});

test("ago formats time deltas", () => {
  const now = Date.now() / 1000;
  assert.equal(ago(now - 30), "just now");
  assert.equal(ago(now - 300), "5m ago");
  assert.equal(ago(now - 7200), "2h ago");
  assert.equal(ago(now - 172800), "2d ago");
});

test("short truncates with ellipsis", () => {
  assert.equal(short("hello", 10), "hello");
  assert.equal(short("hello world!", 6), "hello…");
});

test("stage guessed from status note when stage column is empty", () => {
  const md = `# State
## Units
| unit | stage | status | PR |
|---|---|---|---|
| X1 thing | | working: fixing red CI | #100 |
| X2 other | | working: verifier halfway | #101 |
| X3 build | | working: implementing the feature | #102 |
`;
  const v = buildRunView({ run: "r", path: "/tmp", mtime: Date.now() / 1000, text: md });
  assert.equal(v.rows[0].stage, "fix");
  assert.equal(v.rows[1].stage, "verify");
  assert.equal(v.rows[2].stage, "build");
});
