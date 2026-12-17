// node --test test/merge-model.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { pathRe, branchRules, parseCodeowners, ownersOf, approvers, verdict, isPromotion, promotionTitle, promotionRows, triggeredBy } from "../tui/merge-model.js";

// A typical setup: a one-approval rule you can bypass, a workflows rule you can't, and a
// required check.
const RULESETS = [
  { name: "optional review", target: "branch", enforcement: "active", current_user_can_bypass: "always",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1, require_code_owner_review: false } }] },
  { name: "workflow review", target: "branch", enforcement: "active", current_user_can_bypass: "never",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: [{ type: "pull_request", parameters: { required_approving_review_count: 0, required_reviewers: [
      { file_patterns: ["/.github/workflows/**", "/apps/*/db/migrations/**"], minimum_approvals: 1, reviewer: { id: 7, type: "Team" } }] } }] },
  { name: "required check", target: "branch", enforcement: "active", current_user_can_bypass: "never",
    conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
    rules: [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "deploy gate" }] } }] },
  { name: "release only", target: "branch", enforcement: "active", current_user_can_bypass: "never",
    conditions: { ref_name: { include: ["refs/heads/release/*"], exclude: [] } },
    rules: [{ type: "pull_request", parameters: { required_approving_review_count: 2 } }] },
];
const TEAMS = { 7: { name: "engineering", logins: ["me", "sam", "jacob"] } };
const members = (k) => TEAMS[k] ?? null;
const PASS = [{ name: "deploy gate", status: "COMPLETED", conclusion: "SUCCESS" }, { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }];
const pr = (files, extra = {}) => ({ state: "OPEN", isDraft: false, mergeable: "MERGEABLE", author: { login: "me" }, reviews: [], statusCheckRollup: PASS, files: files.map((path) => ({ path })), ...extra });

test("pathRe: anchored, ** across folders, * within one, folders cover their contents", () => {
  assert.ok(pathRe("/.github/workflows/**").test(".github/workflows/a/b.yml"));
  assert.ok(!pathRe("/.github/workflows/**").test("x/.github/workflows/a.yml"));
  assert.ok(pathRe("/apps/*/db/migrations/**").test("apps/ui/db/migrations/1.sql"));
  assert.ok(!pathRe("/apps/*/db/migrations/**").test("apps/ui/x/db/migrations/1.sql"));
  assert.ok(pathRe("/apps/ui/").test("apps/ui/frontend/x.tsx"));
  assert.ok(pathRe("*.md").test("docs/a/b.md"));
  assert.ok(pathRe("/AGENTS.md").test("AGENTS.md") && !pathRe("/AGENTS.md").test("x/AGENTS.md"));
});

test("branchRules drops rules you can bypass and rules for other branches", () => {
  const r = branchRules(RULESETS, "main", "main");
  assert.deepEqual(r.approvals, []);
  assert.equal(r.reviewers.length, 1);
  assert.deepEqual(r.checks.map((c) => c.context), ["deploy gate"]);
  assert.equal(branchRules(RULESETS, "release/1", "main").approvals[0].n, 2);
});

test("a UI-only PR with a bypassable approval rule is yours to merge ", () => {
  const v = verdict(pr(["apps/ui/frontend/src/X.stories.tsx", "apps/agents/tests/bridges/test_x.py"]), branchRules(RULESETS), members);
  assert.equal(v.state, "merge");
});

test("touching a workflow needs the team's approval, and your own doesn't count", () => {
  const rules = branchRules(RULESETS);
  const v = verdict(pr([".github/workflows/release.yml"], { reviews: [{ author: { login: "me" }, state: "APPROVED" }] }), rules, members);
  assert.equal(v.state, "blocked");
  assert.equal(v.why, "needs engineering review");
  assert.match(v.detail, /workflow review.*release\.yml/);
  const ok = verdict(pr([".github/workflows/release.yml"], { reviews: [{ author: { login: "sam" }, state: "APPROVED" }] }), rules, members);
  assert.equal(ok.state, "merge");
});

test("a later change request cancels an approval", () => {
  assert.deepEqual(approvers([{ author: { login: "sam" }, state: "APPROVED" }, { author: { login: "sam" }, state: "CHANGES_REQUESTED" }], "me"), []);
  assert.deepEqual(approvers([{ author: { login: "sam" }, state: "APPROVED" }, { author: { login: "sam" }, state: "COMMENTED" }], "me"), ["sam"]);
});

test("conflicts, drafts and failing checks block; pending or missing required checks wait", () => {
  const rules = branchRules(RULESETS);
  assert.equal(verdict(pr(["a"], { mergeable: "CONFLICTING" }), rules, members).why, "conflicts");
  assert.equal(verdict(pr(["a"], { isDraft: true }), rules, members).why, "draft");
  const fail = [...PASS, { name: "e2e", status: "COMPLETED", conclusion: "FAILURE" }, { name: "e2e", status: "COMPLETED", conclusion: "FAILURE" }];
  assert.equal(verdict(pr(["a"], { statusCheckRollup: fail }), rules, members).why, "1 check failing");
  assert.equal(verdict(pr(["a"], { statusCheckRollup: [{ name: "lint", status: "IN_PROGRESS", conclusion: "" }] }), rules, members).state, "checks");
  assert.equal(verdict(pr(["a"], { statusCheckRollup: [PASS[1]] }), rules, members).state, "checks"); // the required one hasn't reported
});

test("merged and closed PRs say so", () => {
  assert.equal(verdict(pr(["a"], { state: "MERGED" }), branchRules(RULESETS), members).state, "merged");
  assert.equal(verdict(pr(["a"], { state: "CLOSED" }), branchRules(RULESETS), members).state, "closed");
});

test("code owners bind only when a rule you can't bypass requires them", () => {
  const owners = parseCodeowners("# comment\n/apps/ui/ @org/ui\n/apps/ui/shared/ @alice\n");
  assert.deepEqual(ownersOf(owners, "apps/ui/shared/x.ts"), ["alice"]);
  assert.deepEqual(ownersOf(owners, "apps/ui/x.ts"), ["org/ui"]);
  const loose = branchRules(RULESETS);
  assert.equal(verdict(pr(["apps/ui/x.ts"]), loose, members, owners).state, "merge");
  const strict = branchRules([{ name: "owners", target: "branch", enforcement: "active", current_user_can_bypass: "never",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: [{ type: "pull_request", parameters: { required_approving_review_count: 0, require_code_owner_review: true } }] }]);
  const ui = (k) => (k === "org/ui" ? { name: "ui", logins: ["uma"] } : null);
  assert.equal(verdict(pr(["apps/ui/x.ts"]), strict, ui, owners).why, "needs org/ui");
  assert.equal(verdict(pr(["apps/ui/x.ts"], { reviews: [{ author: { login: "uma" }, state: "APPROVED" }] }), strict, ui, owners).state, "merge");
});

test("promotions: only promote/ branches, approved first, drafts last", () => {
  const rv = (who, state) => ({ author: { login: who }, state });
  const list = [
    { number: 5, title: "promote(api): dev → prod @ v-main_1_abc", headRefName: "promote/api-to-prod-v1", isDraft: false, author: { login: "app/bot" }, reviews: [] },
    { number: 6, title: "⚠️ Merge after #3 · promote(gw): dev → prod @ v-main_2_def", headRefName: "promote/gw", isDraft: true, author: { login: "app/bot" }, reviews: [] },
    { number: 7, title: "promote(a, b): dev → prod", headRefName: "promote/bundle-1", isDraft: false, author: { login: "app/bot" }, reviews: [rv("sam", "APPROVED")] },
    { number: 8, title: "promote(c): dev → prod", headRefName: "promote/c", isDraft: false, author: { login: "app/bot" }, reviews: [rv("sam", "APPROVED"), rv("sam", "DISMISSED")] },
    { number: 9, title: "fix: something", headRefName: "feature/x", isDraft: false, author: { login: "me" }, reviews: [] },
  ];
  const rows = promotionRows(list);
  assert.deepEqual(rows.map((r) => [r.pr, r.state]), [[7, "approved"], [8, "none"], [5, "none"], [6, "draft"]]);
  assert.deepEqual(rows[0].approvedBy, ["sam"]);
  assert.equal(rows[0].what, "a, b");
  assert.equal(promotionTitle("promote(x): staging → prod").what, "x  staging → prod");
  assert.deepEqual(promotionTitle(list[1].title), { what: "gw", after: 3 });
  assert.equal(promotionTitle(list[0].title).what, "api");
  assert.ok(isPromotion("promote/x") && !isPromotion("feature/promote/x"));
});

test("promotions: only the ones you started", () => {
  const p = (n, who) => ({ number: n, title: "promote(x): dev → prod", headRefName: "promote/x", isDraft: false,
    author: { login: "app/bot" }, reviews: [], body: `## Promotion\n\nTriggered by: @${who}\n` });
  assert.equal(triggeredBy(p(1, "me").body), "me");
  assert.equal(triggeredBy(p(1, "github-actions[bot]").body), "github-actions[bot]");
  assert.equal(triggeredBy("no line"), null);
  assert.deepEqual(promotionRows([p(1, "me"), p(2, "someone"), p(3, "github-actions[bot]")], "me").map((r) => r.pr), [1]);
});

test("verdict: cancelled checks only block when required; a later pass wins", () => {
  const rules = { approvals: [], reviewers: [], codeOwners: [], checks: [{ ruleset: "gate", context: "gate" }] };
  const pr = (rollup) => ({ state: "OPEN", isDraft: false, mergeable: "MERGEABLE", files: [], reviews: [], author: { login: "me" }, statusCheckRollup: rollup });
  const c = (name, conclusion, at) => ({ name, status: "COMPLETED", conclusion, completedAt: at });
  assert.equal(verdict(pr([c("docs", "CANCELLED", "2026-01-01T00:00:00Z"), c("gate", "SUCCESS", "2026-01-01T00:00:00Z")]), rules).state, "merge");
  assert.equal(verdict(pr([c("gate", "CANCELLED", "2026-01-01T00:00:00Z")]), rules).why, "1 check failing");
  assert.equal(verdict(pr([c("lint", "FAILURE", "2026-01-01T00:00:00Z"), c("lint", "SUCCESS", "2026-01-01T01:00:00Z"), c("gate", "SUCCESS", "2026-01-01T00:00:00Z")]), rules).state, "merge");
});

test("a PR GitHub hasn't checked for conflicts yet is never offered to merge", () => {
  const v = verdict(pr(["a"], { mergeable: "UNKNOWN" }), { approvals: [], reviewers: [], codeOwners: [], checks: [] }, members);
  assert.deepEqual([v.state, v.why], ["checks", "GitHub is still checking for conflicts"]);
});
test("settled asks again while conflicts are unknown, and keeps a conflict seen on the same head", async () => {
  const { settled } = await import("../tui/merge-model.js");
  const asks = (...answers) => { let i = 0; return async () => ({ state: "OPEN", headRefOid: "h1", mergeable: answers[Math.min(i++, answers.length - 1)] }); };
  const wait = async () => {};
  assert.equal((await settled(asks("UNKNOWN", "UNKNOWN", "CONFLICTING"), { wait })).mergeable, "CONFLICTING");
  assert.equal((await settled(asks("UNKNOWN"), { wait })).mergeable, "UNKNOWN");
  assert.equal((await settled(asks("UNKNOWN"), { wait, last: { head: "h1", mergeable: "CONFLICTING" } })).mergeable, "CONFLICTING");
  assert.equal((await settled(asks("UNKNOWN"), { wait, last: { head: "h0", mergeable: "CONFLICTING" } })).mergeable, "UNKNOWN");
});
