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

test("a lead's own ## Paused section punts the run too, and p takes it out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "punted-"));
  process.env.REX_CONFIG_STATE = dir;
  const { loadPunted, togglePunt, puntedBy } = await import("../tui/lib/punted.js?2");
  const path = join(dir, "state.md");
  writeFileSync(path, "# State\n**Rex session:** x\n\n## Paused\nPaused and punted by you.\nResume from: layer 4.\n\n## For you\n- Do a thing\n");
  const runs = () => [{ run: "a", path, text: readFileSync(path, "utf8") }];
  assert.equal(puntedBy(runs()[0].text), "Paused and punted by you.");
  assert.deepEqual([...loadPunted(runs())], ["a"]);
  assert.equal(togglePunt("a", runs()), false);
  const after = readFileSync(path, "utf8");
  assert.ok(!after.includes("## Paused") && after.includes("## For you\n- Do a thing"));
  assert.equal(puntedBy("# State\n**Paused:** waiting\n"), "waiting");
});

test("a stopped run's line says when it stopped; an item-level punt doesn't stop the run", async () => {
  const { stoppedLine, stoppedSince } = await import("../tui/lib/punted.js");
  const now = new Date(2026, 11, 21, 13);
  const paused = "# Run\n**Paused (Kim via daily, 17 Dec):** \"pause all\". Nothing moves.\n";
  assert.match(stoppedLine(paused), /^\*\*Paused \(Kim/);
  assert.deepEqual(stoppedSince(stoppedLine(paused), now), new Date(2026, 11, 17));
  // The first date is when it stopped; later ones are history.
  assert.deepEqual(stoppedSince("**Punted:** paused all tasks on 16 Dec; already punted on 11 Dec", now), new Date(2026, 11, 16));
  assert.equal(stoppedSince("**Punted:** until you say to resume", now), null);
  // A date later in the year than now is last year's.
  assert.deepEqual(stoppedSince("**Punted:** on 28 Dec", new Date(2027, 0, 3)), new Date(2026, 11, 28));
  assert.equal(stoppedLine("**Punted by Kim, 14 Dec 2026: not now.** Kept for later."), null);
  assert.equal(stoppedLine("**Postponed item, not the run** (a line)"), null);
});
