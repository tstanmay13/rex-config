import { test } from "node:test";
import assert from "node:assert/strict";

// Every library module loads, and the functions other files call from it exist: a deleted
// helper shows up here instead of as a crash in a running pane.
test("library modules load and export what their callers use", async () => {
  const want = {
    "../tui/agents.js": ["listAgents", "parseAgents"],
    "../tui/lib/leads.js": ["rexSession", "findLeads", "boardRows", "needsYou", "runProgress"],
    "../tui/lib/panes.js": ["paneProcess", "paneRunsScript", "isClaude", "nodeBin"],
    "../tui/lib/merge.js": ["mergeVerdict", "promotions", "forget", "me", "reportErrors"],
    "../tui/lib/state.js": ["tables", "section", "decisions", "reportsIn"],
    "../tui/pad-model.js": ["collect", "number", "answered", "padBlock", "chase", "clip"],
    "../tui/board-model.js": ["forYouByRun", "reviewByRun"],
    "../tui/runs.js": ["listRuns"],
  };
  for (const [path, names] of Object.entries(want)) {
    const m = await import(path);
    for (const n of names) assert.equal(typeof m[n], "function", `${path} exports ${n}`);
  }
});
