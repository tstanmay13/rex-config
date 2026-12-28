// The per-PR cache in tui/lib/merge.js, run against a fake `gh` that counts its calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
const calls = join(dir, "calls");
writeFileSync(calls, "");
writeFileSync(join(dir, "gh"), `#!/bin/sh
case "$1 $2" in
  "pr view") echo "$3" >> "${calls}"; echo '{"state":"OPEN","isDraft":false,"mergeable":"MERGEABLE","files":[],"reviews":[],"statusCheckRollup":[],"author":{"login":"a"},"baseRefName":"main","headRefOid":"abc","reviewRequests":[],"title":"t"}' ;;
  "api repos/o/r") echo '{"owner":{"id":1,"login":"o"},"default_branch":"main"}' ;;
  "api repos/o/r/rulesets"*) echo '[]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
process.env.PATH = `${dir}:${process.env.PATH}`;
const { mergeVerdict, SLOW_TTL } = await import("../tui/lib/merge.js");
const asked = (n) => readFileSync(calls, "utf8").split("\n").filter((l) => l === String(n)).length;

test("a PR asked for with the slow limit isn't asked again after 20 seconds; a pad item's is", async (t) => {
  assert.ok(await mergeVerdict("o/r", 1, SLOW_TTL));
  assert.ok(await mergeVerdict("o/r", 2));
  const later = Date.now() + 60_000;
  t.mock.method(Date, "now", () => later);
  await mergeVerdict("o/r", 1, SLOW_TTL);
  await mergeVerdict("o/r", 2);
  assert.equal(asked(1), 1);
  assert.equal(asked(2), 2);
  await mergeVerdict("o/r", 1); // the same PR becomes a pad item: fresh again at once
  assert.equal(asked(1), 2);
});
