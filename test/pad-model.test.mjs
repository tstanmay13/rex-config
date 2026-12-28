import { test } from "node:test";
import assert from "node:assert/strict";
import { collect, number, fresh, markdown, splitAdvice, isQuestion, links, linked, answered, padBlock, seenKey, group, seenKeys } from "../tui/pad-model.js";

const run = { run: "2026-12-09-alpha", session_id: "session:a", lead: "block:a" };
const fy = (ask, pr = null) => ({ ask, pr, url: pr ? `https://github.com/o/r/pull/${pr}` : null });

test("a For you question is a decision, with the lead's advice split off", () => {
  assert.deepEqual(splitAdvice("Split the readback into two PRs? — I'd say yes"), { text: "Split the readback into two PRs?", advice: "I'd say yes" });
  assert.ok(isQuestion("Decide channel model [U7]"));
  assert.ok(isQuestion("Ship without changelog? [U2]"));
  assert.ok(!isQuestion("Send the reviewer a DM"));
  const { items } = collect({ runs: [run], forYou: { [run.run]: [fy("Split it? — I'd say yes"), fy("Run the CLI login")] } });
  assert.deepEqual(items.map((x) => [x.kind, x.text, x.advice, x.run, x.lead]), [
    ["decide", "Split it?", "I'd say yes", "alpha", "block:a"], ["do", "Run the CLI login", "", "alpha", "block:a"]]);
});

test("GitHub decides whether a PR is yours to merge; merged ones drop off", () => {
  const { items, waiting } = collect({
    runs: [run],
    forYou: { [run.run]: [fy("Merge #101 — auth fix", "101"), fy("Merge #102", "102"), fy("Merge #103", "103")] },
    review: { [run.run]: [{ pr: "104", ask: "#104 needs review", url: null }] },
    verdicts: { 101: { state: "merge" }, 102: { state: "blocked", why: "needs engineering review" }, 103: { state: "merged" }, 104: { state: "checks" } },
  });
  assert.deepEqual(items.map((x) => [x.kind, x.pr, x.text]), [["merge", "101", "Merge #101 auth fix"]]);
  assert.deepEqual(waiting.map((x) => x.text), ["#102 — needs engineering review", "#104 needs review — checks running"]);
});

test("a PR the run says needs someone's review is yours when GitHub lets you merge it", () => {
  const { items } = collect({
    runs: [run],
    review: { [run.run]: [{ pr: "105", ask: "#105 knowledge tools — code owner and UI team, required (not requested yet)" }] },
    verdicts: { 105: { state: "merge" } },
  });
  assert.deepEqual(items.map((x) => [x.text, x.why]), [["Merge #105 knowledge tools", "GitHub lets you merge it"]]);
});

test("approved promotions are for you; unapproved ones wait", () => {
  const { items, waiting } = collect({
    promos: [{ pr: 9, what: "worker", state: "approved", approvedBy: "reviewer", url: "u" }, { pr: 8, what: "api", state: "none" }],
  });
  assert.deepEqual(items.map((x) => x.kind), ["promo"]);
  assert.deepEqual(waiting.map((x) => x.text), ["#8 api no approval yet"]);
});

test("numbers stay with their item; a new item takes the lowest free number", () => {
  const a = { key: "a", kind: "merge" }, b = { key: "b", kind: "decide" }, c = { key: "c", kind: "do" };
  const one = number([a, b, c]);
  assert.deepEqual(one.items.map((x) => [x.key, x.n]), [["b", 1], ["c", 2], ["a", 3]]);
  const d = { key: "d", kind: "decide" };
  const two = number([a, c, d], one.numbers); // b answered and gone; d is new
  assert.deepEqual(two.items.map((x) => [x.key, x.n]), [["d", 1], ["c", 2], ["a", 3]]);
  assert.deepEqual(fresh(two.items, Object.keys(one.numbers)).map((x) => x.key), ["d"]);
});

test("the markdown says plainly when nothing needs you", () => {
  assert.match(markdown({ items: [], waiting: [] }, "10:42"), /^\*\*Nothing needs you right now\*\* · 10:42/);
  const md = markdown({ items: [{ n: 1, kind: "decide", text: "Split it?", run: "alpha", advice: "I'd say yes", why: "" }], waiting: [{ text: "#7 needs review", run: "alpha" }] }, "9:00");
  assert.match(md, /- \*\*1\*\* Split it\? — alpha · I'd say yes/);
  assert.match(md, /Waiting on others\n- #7 needs review · alpha/);
});

test("links finds PR numbers and ticket ids, and linked wraps each once", () => {
  const x = { text: "Merge #1234 after ABC-12 (UTF-8, run-abc-12)", advice: "see #99", pr: "1234", url: "https://github.com/o/r/pull/1234" };
  const l = links(x, { repo: "o/r", tickets: { url: "https://t/{id}", teams: ["ABC"] } });
  assert.deepEqual(l, { "#1234": "https://github.com/o/r/pull/1234", "#99": "https://github.com/o/r/pull/99", "ABC-12": "https://t/ABC-12" });
  assert.equal(linked(x.text, l, (k, u) => `[${k}](${u})`), "Merge [#1234](https://github.com/o/r/pull/1234) after [ABC-12](https://t/ABC-12) (UTF-8, run-abc-12)");
  assert.deepEqual(links(x, {}), { "#1234": "https://github.com/o/r/pull/1234" });
});

test("an item that only mentions a merged PR stays; a merge item for it goes", () => {
  const forYou = { [run.run]: [
    { ask: "Start the promotion of #10 now? — I'd start it", pr: "10" },
    { ask: "Merge #10 — the fix", pr: "10" },
  ] };
  const got = collect({ runs: [run], forYou, review: {}, verdicts: { 10: { state: "merged" } }, promos: [] });
  assert.deepEqual(got.items.map((x) => x.text), ["Start the promotion of #10 now?"]);
});

test("answered items leave the list until the lead drops them, then their mark goes", () => {
  const items = [{ key: "a", text: "Ship it?" }, { key: "b", text: "Merge #1" }];
  const got = answered(items, { a: { answer: "yes" }, gone: { answer: "no" } });
  assert.deepEqual(got.items.map((x) => x.key), ["b"]);
  assert.deepEqual(got.sent.map((x) => [x.key, x.answer]), [["a", "yes"]]);
  assert.deepEqual(Object.keys(got.marks), ["a"]);
  assert.match(markdown({ items: got.items, waiting: [], sent: got.sent }, "1:00"), /Working on what you asked\n- Ship it\? — you said: yes; the lead hasn't recorded it yet/);
});

test("a run's Asked by you lines are work in progress, with their status", () => {
  const { working } = collect({ runs: [run], asked: { [run.run]: ["Dependency check on #7 — verifier running [V2]", "Test the gateway on dev"] } });
  assert.deepEqual(working.map((x) => [x.text, x.status, x.run]), [["Dependency check on #7", "verifier running", "alpha"], ["Test the gateway on dev", "", "alpha"]]);
});

test("a blocker without a PR still waits on others", () => {
  const { waiting } = collect({ runs: [run], review: { [run.run]: [{ ask: "TKT-1 vendor access — IT, asked Monday", pr: null }] } });
  assert.deepEqual(waiting.map((x) => x.text), ["TKT-1 vendor access — IT, asked Monday"]);
});

test("a promotion a run already lists shows once, with its approval", () => {
  const forYou = { [run.run]: [{ ask: "Merge #9 auth to prod — needs an approval", pr: "9" }] };
  const { items, waiting } = collect({ runs: [run], forYou, verdicts: { 9: { state: "merge" } }, promos: [{ pr: 9, what: "auth", state: "approved", approvedBy: "reviewer" }] });
  assert.deepEqual(items.map((x) => [x.pr, x.why]), [["9", "approved by reviewer"]]);
  assert.equal(waiting.length, 0);
});

test("a For you question that starts with Approve but isn't a PR approval stays a decision", () => {
  const { items, waiting } = collect({
    runs: [run],
    forYou: { [run.run]: [fy("Approve posting the runner question as a PR comment on #106? — I'd post it there", "106")] },
    verdicts: { 106: { state: "blocked", why: "needs engineering review" } },
  });
  assert.deepEqual(items.map((x) => x.kind), ["decide"]);
  assert.deepEqual(waiting, []);
});

import { periods, queries } from "../tui/lib/prstats.js";
test("PR stat periods start today, on Monday and on the 1st", () => {
  assert.deepEqual(periods(new Date(2026, 11, 10, 15)), { today: "2026-12-10", week: "2026-12-07", month: "2026-12-01", all: null });
  assert.deepEqual(periods(new Date(2026, 11, 6, 9)).week, "2026-11-30"); // a Sunday belongs to the week that began Monday
  assert.equal(queries("acme", new Date(2026, 11, 10))[0].q, "author:@me org:acme is:pr is:merged merged:>=2026-12-10");
});

test("an Incident: line from a run is an incident and comes before everything else", () => {
  const { items } = collect({ runs: [run], forYou: { [run.run]: [fy("Decide the split?"), fy("Incident: public API 5xx for two tenants since 14:02 — rollback recommended [I1]")] } });
  assert.deepEqual(items.map((x) => x.kind), ["decide", "incident"]);
  assert.deepEqual(number(items).items.map((x) => x.kind), ["incident", "decide"]);
});

import { pick, reposNamed } from "../tui/lib/prrepo.js";
test("a run spanning repos links each PR to its own repo", () => {
  const x = { text: "Merge #9407 — opens the docs PR after site#216 lands", advice: "" };
  const l = links(x, { repo: "o/site", prRepo: { 9407: "o/main" } });
  assert.equal(l["#9407"], "https://github.com/o/main/pull/9407");
  assert.equal(l["site#216"], "https://github.com/o/site/pull/216");
  assert.equal(l["#216"], undefined); // the number inside site#216 isn't a bare ref
  assert.equal(linked(x.text, l, (k, u) => `[${k}](${u})`), "Merge [#9407](https://github.com/o/main/pull/9407) — opens the docs PR after [site#216](https://github.com/o/site/pull/216) lands");
});
test("a bare PR number found in two repos means the newer PR", () => {
  assert.equal(pick([{ repo: "o/main", created: "2019-01-01T00:00:00Z" }, { repo: "o/site", created: "2026-12-08T00:00:00Z" }]), "o/site");
  assert.equal(pick([{ repo: "o/main", created: null }, { repo: "o/site", created: null }]), null);
  assert.deepEqual(reposNamed("see site#216 and https://github.com/o/main/pull/1 and a #5", "o").sort(), ["o/main", "o/site"]);
});

import { held } from "../tui/pad-model.js";
test("a waiting line becomes a merge only when it waits on a bypassable review", () => {
  assert.equal(held("#901 is done; it waits for the domain, then a promotion [W2]"), true);
  assert.equal(held("#902 needs one approval from an engineering CI reviewer, and goes after #900 [U7]"), true);
  assert.equal(held("site#16 is done; it waits for the domain and needs your bypass or an approval"), true);
  assert.equal(held("#903 needs Engineering's approval (asked 3 Dec), then it's yours [U1]"), false);
  assert.equal(held("#904 Valkey cache — waiting on Platform review [U1]"), false);
});

import { chase } from "../tui/pad-model.js";
test("reviews to chase: only review waits, ranked not-requested, stalled, oldest, then decisions", () => {
  const w = (run, pr, ask, why) => ({ run, pr, ask, why, text: `#${pr} ${ask.replace(/^#\d+\s*/, "")}${why ? ` — ${why}` : ""}` });
  const waiting = [
    w("docs", "901", "#901 is done; it waits for the domain, then a promotion"),
    w("docs", "902", "#902 needs one CI config approval and two guidance approvals (not requested yet)", "needs engineering review · needs guidance review"),
    w("idem", "903", "#903 needs Engineering's approval (asked 3 Dec); the cleanup steps follow", "needs engineering review"),
    w("stan", "904", "#904 needs the agents team's review of the prompt change", "needs agents review"),
    w("cli", "905", "#905 needs one approval from an engineering CI reviewer (asked 4 Dec)", "needs engineering review"),
    w("stan", "906", "#906 needs a code owner's review; you're holding it until you decide the name", "needs ui review"),
    w("stan", "907", "#907 needs the agents team's review (asked 1 Dec), and Alex is deciding the runner", "needs agents review"),
    { run: "docs", pr: null, text: "Point the domain at the website — held as the last step" },
  ];
  const { chase: c, waiting: rest } = chase({ waiting, items: [], working: [{ run: "stan" }, { run: "docs" }] }, new Date(Date.UTC(2026, 11, 11)));
  assert.deepEqual(c.map((x) => x.pr), ["902", "903", "905", "904", "907"]);
  assert.equal(c[0].text, "#902 needs one CI config approval and two guidance approvals (not requested yet) — review: engineering, guidance");
  assert.equal(c[2].text, "#905 needs one approval from an engineering CI reviewer (asked 4 Dec) — review: engineering");
  assert.deepEqual(rest.map((x) => x.pr), ["901", "906", null]); // a domain hold, a "holding it until", a no-PR wait
});

test("copy keeps links as HTML for Slack and writes URLs out in plain text", async () => {
  const { clip } = await import("../tui/pad-model.js");
  const u = "https://github.com/o/r/pull/901";
  const got = clip([
    { heading: "Reviews to chase" },
    { text: "#901 needs a <CI> review & #9010 too", links: { "#901": u }, run: "x" },
    { n: 2, kind: "answer", text: "pick one", links: {} },
  ]);
  assert.equal(got.html, `<b>Reviews to chase</b><br><a href="${u}">#901</a> needs a &lt;CI&gt; review &amp; #9010 too<br>2. Answer: pick one`);
  assert.equal(got.plain, `Reviews to chase\n#901 (${u}) needs a <CI> review & #9010 too\n2. Answer: pick one`);
});


test("a tagged item keeps its key, number and answer when the lead rewords it", () => {
  const runs = [{ run: "2026-01-01-x", state: "/r/x/state.md" }];
  const fy = (ask, unit) => ({ ask, unit, pr: null });
  const before = collect({ runs, forYou: { "2026-01-01-x": [fy("Decide the channel model? [D3]", "D3")] } });
  const after = collect({ runs, forYou: { "2026-01-01-x": [fy("Decide which channel model to use? [D3]", "D3")] } });
  assert.equal(before.items[0].key, "t:2026-01-01-x:D3");
  assert.equal(after.items[0].key, before.items[0].key);
  // Numbers and marks saved under the old text key carry over through the alias.
  const old = { [`f:2026-01-01-x:Decide which channel model to use? [D3]`]: 4 };
  assert.equal(number(after.items, old).items[0].n, 4);
  const marks = { [`f:2026-01-01-x:Decide which channel model to use? [D3]`]: { answer: "yes", at: 1 } };
  assert.equal(answered(after.items, marks).sent.length, 1);
  assert.equal(fresh(after.items, [`f:2026-01-01-x:Decide which channel model to use? [D3]`]).length, 0);
});

test("a tag used twice in one run, or no tag, keys by text", () => {
  const runs = [{ run: "r" }];
  const got = collect({ runs, forYou: { r: [
    { ask: "Do one thing [U1]", unit: "U1" }, { ask: "Do another [U1]", unit: "U1" }, { ask: "Do untagged", unit: "" },
  ] } });
  assert.deepEqual(got.items.map((x) => x.key), ["f:r:Do one thing [U1]", "f:r:Do another [U1]", "f:r:Do untagged"]);
});

test("an item that drops out for a pass comes back with its number; after the hold it doesn't", async () => {
  const { HOLD_MS } = await import("../tui/pad-model.js");
  const a = { key: "pr:901", kind: "merge" }, b = { key: "pr:902", kind: "merge" };
  const first = number([a, b], {}, {}, 0);
  assert.deepEqual(first.items.map((x) => x.n), [1, 2]);
  const gone = number([b], first.numbers, first.seen, 5_000);       // a missing for one pass
  assert.equal(gone.items[0].n, 2);
  const back = number([a, b], gone.numbers, gone.seen, 10_000);
  assert.deepEqual(back.items.map((x) => [x.key, x.n]), [["pr:901", 1], ["pr:902", 2]]);
  const later = number([b], back.numbers, back.seen, 10_000 + HOLD_MS + 1);
  assert.equal("pr:901" in later.numbers, false);
});

test("an answered mark survives its item being missing for a pass, for a day", async () => {
  const { MARK_MS } = await import("../tui/pad-model.js");
  const at = new Date(0).toISOString();
  const marks = { "pr:901": { answer: "merge", at } };
  const gone = answered([], marks, 1000);
  assert.deepEqual(Object.keys(gone.marks), ["pr:901"]);
  const back = answered([{ key: "pr:901", kind: "merge" }], gone.marks, 2000);
  assert.equal(back.sent.length, 1);
  assert.deepEqual(answered([], marks, MARK_MS + 1).marks, {});
});

test("'Approve and merge #N' is a merge item and keeps its tag", () => {
  const got = collect({ runs: [{ run: "r" }], forYou: { r: [{ ask: "Approve and merge #905 — promotes the worker [P1]", unit: "P1", pr: "905" }] }, verdicts: { 905: { state: "open", mergeable: true, why: "GitHub lets you merge it" } } });
  const x = [...got.items, ...got.waiting].find((i) => i.pr === "905");
  assert.equal(x.key, "pr:905");
  assert.equal(x.tag, "P1");
});

test("padBlock: numbered items with links, (new) only against a previous render, the rest as counts", () => {
  const pad = {
    items: [
      { key: "pr:901", n: 1, kind: "merge", text: "Merge #901", run: "x", why: "GitHub lets you merge it", links: { "#901": "https://example.test/pull/901" } },
      { key: "t:r:D2", alias: "f:r:Pick? [D2]", n: 3, kind: "decide", text: "Pick?", run: "r", advice: "I'd pick A" },
    ],
    chase: [{}], waiting: [{}, {}], working: [{}], sent: [{}],
  };
  const first = padBlock(pad, null);
  assert.equal(first.text, "**Pad**\n\n- **1** Merge [#901](https://example.test/pull/901) — x · GitHub lets you merge it\n- **3** Pick? — r · I'd pick A\n\nAlso on the pad: 2 in progress, 2 waiting on others, 1 review to chase.\n");
  assert.deepEqual(first.keys, ["pr:901", "t:r:D2"]);
  const later = padBlock(pad, ["f:r:Pick? [D2]"]);   // shown before under its text key
  assert.match(later.text, /- \*\*1\*\* Merge .* \(new\)\n- \*\*3\*\* Pick\? — r · I'd pick A\n/);
  assert.match(padBlock({ items: [] }).text, /Nothing needs you\./);
});

test("a waiting PR someone else wrote is never offered to merge; yours is", () => {
  const review = { r: [{ ask: "Alex's #911 and #912 merging — then we start option 1 [NX]", pr: "911" }, { ask: "#913 the new parser — needs a review from the core team [U2]", pr: "913" }] };
  const verdicts = { 911: { state: "merge", author: "alex" }, 913: { state: "merge", author: "me-dev" } };
  const got = collect({ runs: [{ run: "r" }], review, verdicts, me: "Me-Dev" });
  assert.deepEqual(got.items.map((x) => x.pr), ["913"]);
  assert.deepEqual(got.waiting.map((x) => x.pr), ["911"]);
});

test("held: punted, don't-merge and non-review waits hold; review waits don't", async () => {
  const { held } = await import("../tui/pad-model.js");
  assert.equal(held("#914 (approval actions) — punted by you; waits on Alex's audit of how useful approval actions are (agreed in a thread)"), true);
  assert.equal(held("#914 — approved, but don't merge yet"), true);
  assert.equal(held("#914 — waits on the platform team's review"), false);
  assert.equal(held("#914 — waiting for approval"), false);
  assert.equal(held("#914 — waits on code owners"), false);
  assert.equal(held("#914 — waits on the domain move"), true);
});

test("verdicts keyed by run: the same PR number in two runs' repos doesn't collide", () => {
  const review = { a: [{ ask: "#920 first thing — review [U1]", pr: "920" }], b: [{ ask: "#920 other repo's thing — review [U2]", pr: "920" }] };
  const verdicts = { "a#920": { state: "merged" }, "b#920": { state: "blocked", why: "needs review" } };
  const got = collect({ runs: [{ run: "a" }, { run: "b" }], review, verdicts });
  assert.deepEqual([...got.items, ...got.waiting].map((x) => [x.run, x.pr]), [["b", "920"]]);
});

test("a merge line whose PR moved since it was checked isn't offered; one still at the checked commit is", () => {
  const forYou = { r: [
    { ask: "Merge #940 the parser [U1 @abc1234]", unit: "U1 @abc1234", sha: "abc1234", pr: "940" },
    { ask: "Merge #941 the docs [U2 @def5678]", unit: "U2 @def5678", sha: "def5678", pr: "941" },
  ] };
  const verdicts = { 940: { state: "merge", head: "abc1234ffff" }, 941: { state: "merge", head: "0000000aaaa" } };
  const got = collect({ runs: [{ run: "r" }], forYou, verdicts });
  assert.deepEqual(got.items.map((x) => [x.pr, x.sha]), [["940", "abc1234"]]);
  assert.match(got.waiting[0].text, /#941 .*changed since it was checked \(checked def5678, now 0000000\)/);
});

test("a moved PR waits for its lead, not in Reviews to chase", async () => {
  const { chase } = await import("../tui/pad-model.js");
  const forYou = { r: [{ ask: "Merge #941 the docs [U2 @def5678]", unit: "U2 @def5678", sha: "def5678", pr: "941" }] };
  const got = collect({ runs: [{ run: "r" }], forYou, verdicts: { 941: { state: "merge", head: "0000000aaaa" } } });
  const c = chase(got);
  assert.equal(c.chase.length, 0);
  assert.equal(c.waiting.length, 1);
});

test("a question asked again under an answered tag comes back, with the earlier answer, and is announced once", () => {
  const item = (text) => ({ key: "t:r:C1", alias: `f:r:${text}`, tag: "C1", kind: "do", run: "r", text, why: "" });
  const first = item("Run the check and sign in [C1]"), again = item("The check stopped: say rerun, or paste its last lines [C1]");
  const marks = { "t:r:C1": { answer: "ran it", at: "2026-01-01T00:00:00Z", text: first.text } };
  // Same question, only case, spacing or punctuation changed: still answered.
  assert.equal(answered([item("run the check, and sign in  [C1]")], marks).sent.length, 1);
  const got = answered([again], marks);
  assert.equal(got.sent.length, 0);
  assert.equal(got.items[0].why, "asked again; you said: ran it");
  assert.deepEqual(got.marks, marks); // kept, so the earlier answer stays on the item
  // Known under its plain key, it is still new once for this answer.
  assert.equal(fresh(got.items, ["t:r:C1"]).length, 1);
  assert.equal(fresh(got.items, ["t:r:C1", seenKey(got.items[0])]).length, 0);
  const block = padBlock({ items: got.items.map((x) => ({ ...x, n: 1 })) }, ["t:r:C1"]);
  assert.match(block.text, /\(new\)/);
  assert.doesNotMatch(padBlock({ items: got.items }, block.keys).text, /\(new\)/);
  // Answering the new question files it again.
  assert.equal(answered([again], { "t:r:C1": { answer: "rerun", at: "2026-01-02T00:00:00Z", text: again.text } }).sent.length, 1);
});

test("a mark from before marks kept the question takes the text it first sees", () => {
  const x = { key: "t:r:C1", kind: "do", text: "Do it [C1]" };
  const got = answered([x], { "t:r:C1": { answer: "done", at: "2026-01-01T00:00:00Z" } });
  assert.equal(got.sent.length, 1);
  assert.equal(answered([{ ...x, text: "Do another thing [C1]" }], got.marks).items.length, 1);
});

test("every stopped run gets a line: how long, and the open PRs of yours it holds", async () => {
  const { paused, pausedText } = await import("../tui/pad-model.js");
  const app = "acme/app", now = new Date(2026, 11, 21, 13);
  const prs = ["584", "996", "777"].map((pr) => ({ repo: app, pr, title: `T${pr}` }));
  const runs = [
    { run: "2026-12-10-quiet", text: "**Punted:** later", hidden: true, forYou: 0 },
    { run: "2026-12-09-cleanup", text: "**Punted:** paused all tasks on 16 Dec\n", hidden: true, forYou: 2 },
    { run: "2026-12-07-research", hidden: false, forYou: 0,
      text: "**Paused (via daily, 17 Dec):** stop\n**Exception (via daily, 21 Dec):** U32 (#584) is resumed\n| U32 | #584 |\n| U9 | #996 |\n" },
  ];
  const got = paused({ runs, prs, usual: app, now });
  assert.deepEqual(got.map((p) => pausedText(p)), [
    "research · paused 4 days (since 17 Dec) · your open PRs: #584 (resumed), #996",
    "cleanup · paused 5 days (since 16 Dec) · hidden from the pad, 2 for you",
    "quiet · paused · nothing open",
  ]);
  assert.equal(got[0].links["#584"], "https://github.com/acme/app/pull/584");
  const md = markdown({ items: [], waiting: [], paused: got }, "1:00");
  assert.match(md, /Paused by you\n- research · paused 4 days .*\n- cleanup .*\n- quiet · paused · nothing open/);
  // Daily's block names the runs holding something and counts the rest.
  const block = padBlock({ paused: got }).text;
  assert.match(block, /Paused by you:\n- research · paused 4 days \(since 17 Dec\) · your open PRs: \[#584\]\(.*\) \(resumed\), \[#996\]\(.*\)\n- cleanup .*2 for you\n1 more paused run with nothing open\./);
  assert.doesNotMatch(padBlock({}).text, /Paused/);
});

test("a run's questions and answers are one item: lettered questions, answers folded in", () => {
  const it = (tag, text, o = {}) => ({ key: `t:r:${tag}`, tag, kind: "do", run: "r", state: "/r/state.md", text, advice: "", why: "", ...o });
  const list = [
    it("A1", "Open links on the web? [A1]", { kind: "decide", advice: "I'd do it" }), it("B1", "Answer: the test passed [B1]"),
    it("C1", "Close the old PR [C1]"), it("G1", "Answer the 5 planning questions? [G1]", { kind: "decide" }),
    it(null, "Merge #9", { key: "pr:9", kind: "merge" }), it("Z", "Alone", { state: "/other/state.md", run: "other" }),
  ];
  const one = group(list);
  assert.deepEqual(one.items.map((x) => x.key), ["g:/r/state.md", "t:r:G1", "pr:9", "t:r:Z"]);
  const g = one.items[0];
  assert.equal(g.text, "2 things to answer, 1 answer to what you asked");
  assert.deepEqual(g.parts.map((x) => [x.letter, x.tag, !!x.reply]), [["a", "A1", false], ["b", "C1", false], [undefined, "B1", true]]);
  assert.match(g.detail, /### a\. Open links on the web\?\n→ I'd do it/);
  const block = padBlock({ items: [{ ...g, n: 2 }] }, ["t:r:A1", "t:r:B1"]);
  assert.match(block.text, /- \*\*2\*\* 2 things to answer.*— r\n   - \*\*a\*\* Open links on the web\? — I'd do it\n   - \*\*b\*\* Close the old PR \(new\)/);
  assert.deepEqual(block.keys, seenKeys([g]));
  assert.equal(fresh([g], seenKeys([g])).length, 0);
  assert.equal(fresh([g], ["t:r:A1", "t:r:B1"]).length, 1);
  // b keeps its letter when a goes, and the run keeps its one item down to the last line.
  const later = group([list[2]], { "g:/r/state.md": 2 }, one.letters);
  assert.deepEqual(later.items[0].parts.map((x) => x.letter), ["b"]);
});

test("the pad block has no numbered list, which markdown would renumber", () => {
  const r = { key: "t:r:B1", tag: "B1", kind: "do", run: "r", state: "/r/state.md", text: "Answer: it passed [B1]", advice: "", why: "" };
  const { items } = group([r, { ...r, key: "t:r:B2", tag: "B2" }]);
  const items16 = items.map((x) => ({ ...x, n: 16 }));
  for (const text of [padBlock({ items: items16 }).text, markdown({ items: items16, waiting: [] }, "1:00")]) {
    assert.doesNotMatch(text, /^\s*\d+\. /m);
    assert.match(text, /^- \*\*16\*\* 2 answers to what you asked — r · nothing to decide; say "read" to clear them$/m);
  }
});

test("an open PR nothing on the pad mentions is listed; a punted run's PRs, shown ones and merged ones are not", async () => {
  const { untracked } = await import("../tui/pad-model.js");
  const app = "acme/app", infra = "acme/infra", url = (r, n) => `https://github.com/${r}/pull/${n}`;
  const prs = [[infra, "938"], [app, "901"], [app, "902"], [app, "903"], [app, "904"], [app, "905"], [infra, "902"]].map(([repo, pr]) => ({ repo, pr, title: `T${pr}`, created: pr === "938" ? "2026-12-17T00:00:00Z" : "2026-11-01T00:00:00Z" }));
  const got = untracked({
    prs, usual: app,
    shown: [{ url: url(app, "901") }, { links: { "#903": url(app, "903") } }],
    punted: ["- Redirects — #902 is done"],
    open: [{ run: "2026-12-01-export", text: "| U1 | parked | #904 |" }],
    verdicts: { [`${infra}#938`]: { state: "blocked", why: "needs 1 approval", asked: [] }, [`${app}#905`]: { state: "merged", why: "merged" } },
  });
  assert.deepEqual(got.map((x) => [x.url, x.run, x.why]), [
    [url(infra, "938"), "no run", "needs 1 approval · nobody asked to review"],
    [url(app, "904"), "export", ""],
    [url(infra, "902"), "no run", ""],   // the punted run's #902 is the app's, not this one
  ]);
  const block = padBlock({ items: [], untracked: got }, null, Date.parse("2026-12-18T00:00:00Z")).text;
  assert.match(block, /nothing here tracks:\n- \[#938\]\(.*\) T938 · needs 1 approval · nobody asked to review · no run\n\nAlso/);
  assert.match(block, /0 reviews to chase, 2 older open PRs nothing tracks\./);
});

test("a run that waits on a PR can't hide another run's merge line for it, whichever is read first", () => {
  const waits = { run: "2026-01-02-tests" }, asks = { run: "2026-01-01-checks" };
  const input = {
    forYou: { [asks.run]: [{ ask: "Merge #12 — flags strict checks", pr: "12", unit: "U1" }] },
    review: { [waits.run]: [{ ask: "#12 flags strict checks — approved, still open", pr: "12" }] },
    verdicts: { [`${asks.run}#12`]: { state: "merge", why: "you can merge" }, [`${waits.run}#12`]: { state: "merge", why: "you can merge" } },
  };
  for (const runs of [[waits, asks], [asks, waits]]) {
    const got = collect({ ...input, runs });
    assert.deepEqual(got.items.map((x) => [x.pr, x.run]), [["12", "checks"]]);
    assert.equal(got.waiting.length, 0);
  }
});
