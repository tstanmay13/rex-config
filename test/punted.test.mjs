// node --test test/punted.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("a run is punted by punted.json or by its state.md, and p unpunts either", async () => {
  const dir = mkdtempSync(join(tmpdir(), "punted-"));
  process.env.REX_CONFIG_STATE = dir;
  const { loadPunted, togglePunt, puntedBy } = await import("../tui/lib/punted.js");
  const path = join(dir, "state.md");
  const text = "# State\n\n**Rex session:** x (session:1) · lead block:2\n**Punted:** waiting on a reply\n\n## For you\n";
  writeFileSync(path, text);
  const runs = () => [{ run: "a", path, text: readFileSync(path, "utf8") }, { run: "b", path: null, text: "# State\n" }];
  assert.equal(puntedBy(text), "waiting on a reply");
  assert.deepEqual([...loadPunted(runs())], ["a"]);
  assert.equal(togglePunt("b", runs()), true);           // board punt of another run
  assert.deepEqual([...loadPunted(runs())].sort(), ["a", "b"]);
  assert.equal(togglePunt("a", runs()), false);          // p on the lead-punted run unpunts it
  assert.equal(puntedBy(readFileSync(path, "utf8")), null);
  assert.ok(readFileSync(path, "utf8").includes("**Rex session:**"));
  assert.deepEqual([...loadPunted(runs())], ["b"]);
});
