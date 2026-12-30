import { test } from "node:test";
import assert from "node:assert/strict";
import { fileToRead, openReader } from "../tui/lib/reader.js";

test("fileToRead: the item's first markdown report, else its run's state file", () => {
  assert.equal(fileToRead({ state: "/r/state.md", detailRefs: ["/r/reports/a.json", "/r/reports/b.md"] }), "/r/reports/b.md");
  assert.equal(fileToRead({ state: "/r/state.md", detailRefs: ["/r/reports/a.html"] }), "/r/state.md");
  assert.equal(fileToRead({ state: "/r/state.md" }), "/r/state.md");
  assert.equal(fileToRead({}), null);
});

const fake = (over = {}) => {
  const calls = [];
  const run = async (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    for (const [k, v] of Object.entries(over)) if (line.startsWith(k)) return { code: 0, stdout: "", stderr: "", ...v };
    if (line.startsWith("rex block inspect")) return { code: 0, stdout: '{"session_id":"S"}' };
    if (line.startsWith("rex block ls")) return { code: 0, stdout: '{"blocks":[{"label":"pad","block_id":"P"},{"label":"reader","block_id":"OLD"}]}' };
    if (line.startsWith("rex split")) return { code: 0, stdout: '{"block_id":"NEW"}' };
    return { code: 0, stdout: "" };
  };
  return { calls, run };
};

test("openReader: replaces the old reader, never another pane, and fills the tab", async () => {
  const { calls, run } = fake();
  assert.equal(await openReader("/r/a.md", "P", run), null);
  assert.deepEqual(calls.filter((c) => c.includes("close")), ["rex block close -s S OLD"]);
  assert.ok(calls.includes("rex split -s S -b P --label reader --json -- mdd /r/a.md"));
  assert.equal(calls.at(-1), "rex block zoom -s S -b NEW --on");
});

test("openReader: says what is wrong when mddog is missing or Rex refuses", async () => {
  const missing = fake({ mdd: { code: 127 } });
  assert.match(await openReader("/r/a.md", "P", missing.run), /brew install mddog/);
  assert.equal(missing.calls.length, 1);
  assert.match(await openReader("/r/a.md", "P", fake({ "rex split": { code: 1, stderr: "no room" } }).run), /no room/);
  assert.match(await openReader("/r/a.md", undefined, fake().run), /Rex pane/);
});
