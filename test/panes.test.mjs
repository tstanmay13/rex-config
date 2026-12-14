import { test } from "node:test";
import assert from "node:assert/strict";
import { isClaude, nodeBin } from "../tui/lib/panes.js";

test("isClaude: a pane whose foreground is Claude Code, not a shell or a looped script", () => {
  assert.equal(isClaude({ foreground: { argv0: "claude", path: "/Users/x/.local/share/claude/versions/2.1.0" } }), true);
  assert.equal(isClaude({ foreground: { argv0: "2.1.0", path: "/Users/x/.local/share/claude/versions/2.1.0" } }), true);
  assert.equal(isClaude({ foreground: { argv0: "-zsh", path: "/bin/zsh" } }), false);
  assert.equal(isClaude({ foreground: { argv0: "/bin/sh", path: "/bin/bash" } }), false);
  assert.equal(isClaude(null), false);
});

test("nodeBin: REX_CONFIG_NODE wins; never a Cellar path when a stable one exists", () => {
  process.env.REX_CONFIG_NODE = "/custom/node";
  assert.equal(nodeBin(), "/custom/node");
  delete process.env.REX_CONFIG_NODE;
  assert.doesNotMatch(nodeBin(), /\/Cellar\//);
});

test("isClaude: Claude running a command is still Claude", () => {
  assert.equal(isClaude({ foreground: { argv0: "bash", path: "/bin/bash" }, ancestors: [{ argv0: "claude", path: "/x/claude/versions/2" }, { argv0: "-zsh" }] }), true);
  assert.equal(isClaude({ foreground: { argv0: "-zsh" }, ancestors: [{ argv0: "login" }] }), false);
});
