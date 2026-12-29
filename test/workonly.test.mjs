import { test } from "node:test";
import assert from "node:assert/strict";
import { outsideOrg, workOnly } from "../tui/lib/workonly.js";

const unit = (worktree) => `## Units\n| unit | stage | status | PR | branch | implementer | verifier | runner | worktree |\n|---|---|---|---|---|---|---|---|---|\n| U1 a | build | working | #1 | b | w | v | | ${worktree} |\n`;
const pr = (repo) => `- Merge https://github.com/${repo}/pull/12\n`;
const remotes = async (dir) => ({ "/w/acme": "acme/app", "/w/me": "me/site" })[dir] ?? null;

test("a run is left out only when it names repos and none is in the org", async () => {
  assert.equal(await outsideOrg(pr("me/site"), "acme", remotes), true);
  assert.equal(await outsideOrg(unit("/w/me"), "acme", remotes), true);
  assert.equal(await outsideOrg(pr("me/site") + pr("Acme/app"), "acme", remotes), false);
  assert.equal(await outsideOrg(pr("me/site") + unit("/w/acme"), "acme", remotes), false);
});

test("a run that names no repo, or only links to someone's code, is kept", async () => {
  assert.equal(await outsideOrg("## For you\n- Decide the name [D1]\n", "acme", remotes), false);
  assert.equal(await outsideOrg("See https://github.com/other/lib/blob/main/a.js", "acme", remotes), false);
  assert.equal(await outsideOrg(unit("/w/gone"), "acme", remotes), false);
});

test("with no org set, every run is kept", async () => {
  const runs = [{ run: "a", text: pr("me/site") }];
  assert.deepEqual(await workOnly(runs, null, remotes), runs);
});
