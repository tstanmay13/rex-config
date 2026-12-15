import { test } from "node:test";
import assert from "node:assert/strict";


test("decisions: entries by the heading's first word, shared tags joined, long ones cut", async () => {
  const { decisions, reportsIn } = await import("../tui/lib/state.js");
  const md = [
    "# State", "## For you", "- Pick one? [D1]",
    "## Decisions",
    "### D1 Which channel model?", "Option A is simpler. See reports/04-options.md.",
    "### NX: next work", "first",
    "### NX typing research", "second",
    "## Units", "| Unit |",
  ].join("\n");
  const d = decisions(md);
  assert.deepEqual(Object.keys(d), ["D1", "NX"]);
  assert.match(d.D1, /^### D1 Which channel model\?\nOption A/);
  assert.equal(d.NX, "### NX: next work\nfirst\n\n### NX typing research\nsecond");
  assert.deepEqual(reportsIn(d.D1), ["reports/04-options.md"]);
  assert.deepEqual(reportsIn("Full list: reports/questions-1.md"), ["reports/questions-1.md"]); // planning questions
  const long = decisions(["## Decisions", "### D9 x", ...Array.from({ length: 80 }, (_, i) => `l${i}`)].join("\n"), 10);
  assert.equal(long.D9.split("\n").length, 11);
  assert.match(long.D9, /71 more lines/);
  assert.deepEqual(decisions("# no decisions"), {});
});
