import assert from "node:assert/strict";
import { parseWorktrees, annotate } from "../bin/worktree-prune";

const porcelain = `worktree /r/app
HEAD aaa
branch refs/heads/main

worktree /r/app-worktrees/merged
HEAD bbb
branch refs/heads/me/merged

worktree /r/app-worktrees/dirty
HEAD ccc
branch refs/heads/me/dirty

worktree /r/app-worktrees/gone
HEAD ddd
branch refs/heads/me/gone
prunable gitdir file points to non-existent location

worktree /r/bare
bare`;

const trees = parseWorktrees(porcelain, "/r/app");
assert.deepEqual(trees.map((t) => t.path), ["/r/app-worktrees/merged", "/r/app-worktrees/dirty", "/r/app-worktrees/gone"], "main and bare are skipped");
assert.equal(trees[0].branch, "me/merged");
assert.equal(trees[2].prunable, true);

const prs = [
  { number: 5, state: "OPEN", headRefName: "me/merged" },
  { number: 9, state: "MERGED", headRefName: "me/merged" }, // newest PR per branch wins
  { number: 7, state: "MERGED", headRefName: "me/dirty" },
];
const blocks = [
  { block_id: "b1", cwd: "/r/app-worktrees/merged/src" },
  { block_id: "b2", cwd: "/r/app-worktrees/merged-other" }, // a sibling, not inside
];
const out = annotate(trees, prs, (p) => p.endsWith("/dirty"), blocks);
const by = Object.fromEntries(out.map((t) => [t.path.split("/").pop(), t]));
assert.equal(by.merged.pr.number, 9);
assert.equal(by.merged.selected, true, "merged and clean starts selected");
assert.deepEqual(by.merged.blocks, ["b1"], "only panes inside the worktree");
assert.equal(by.dirty.selected, false, "dirty is never selected");
assert.equal(by.gone.dirty, false, "a prunable tree is not checked for changes");
assert.equal(out[0].path, "/r/app-worktrees/merged", "selected first");
