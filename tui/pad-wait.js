#!/usr/bin/env node
// pad-wait: block until the pad's Waiting on you list (pad.json `items`; never working or
// waiting) has an item daily hasn't been told about, print those items, exit.
// daily runs it as a background command, so Claude Code wakes daily when it exits, without typing
// into daily's pane. It only reads pad.json every few seconds; no model runs while it waits.
//
// Seen keys live in <state>/daily-seen.json (kept 7 days, so an item that leaves and comes back
// isn't announced twice). With no seen file yet, everything listed now counts as seen: daily
// reads the whole pad when it starts.
// A short settle (SETTLE_MS) lets items written together arrive as one wake-up.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { stateHome } from "./lib/host.js";
import { fresh, seenKeys } from "./pad-model.js";

const POLL_MS = 5_000, SETTLE_MS = 20_000, KEEP_MS = 7 * 86400_000;
const padPath = join(stateHome(), "pad.json"), seenPath = join(stateHome(), "daily-seen.json");
const read = (p, d) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return d; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const items = () => read(padPath, { items: [] }).items ?? [];

function saveSeen(seen, keys) {
  const now = Date.now();
  for (const k of keys) seen[k] = now;
  for (const [k, at] of Object.entries(seen)) if (now - at > KEEP_MS) delete seen[k];
  writeFileSync(seenPath, JSON.stringify(seen));
}

const seen = read(seenPath, null) ?? {};
if (!existsSync(seenPath)) saveSeen(seen, seenKeys(items()));

for (;;) {
  if (fresh(items(), Object.keys(seen)).length) {
    await sleep(SETTLE_MS);
    const got = fresh(items(), Object.keys(seen));
    if (got.length) {
      const before = Object.keys(seen);
      saveSeen(seen, seenKeys(got));
      console.log(`New on the pad (${got.length}):`);
      for (const x of got) {
        console.log(`${x.n}. [${x.kind}] ${x.text} — ${x.run}${x.state ? ` · state: ${x.state}` : ""}`);
        if (x.parts) {
          for (const y of x.parts) {
            const isNew = fresh([y], before).length ? " (new)" : "";
            console.log(`   ${y.reply ? "answer:" : `${y.letter}.`} ${y.text}${y.why ? ` — ${y.why}` : ""}${y.advice ? ` — ${y.advice}` : ""}${isNew}`);
          }
          console.log("   (background for each: the item's detail in pad.json)");
          continue;
        }
        if (x.again) console.log(`   ${x.why}`);
        if (x.advice) console.log(`   lead recommends: ${x.advice}`);
        // The start of its Decisions entry; the whole entry is the item's `detail` in pad.json.
        const lines = (x.detail ?? "").split("\n").filter((l) => l.trim() && !/^###\s/.test(l));
        for (const l of lines.slice(0, 3)) console.log(`   | ${l.length > 200 ? `${l.slice(0, 200)}…` : l}`);
        if (lines.length > 3) console.log(`   | … (${lines.length - 3} more lines: the item's detail in pad.json)`);
        if (x.kind === "decide" && !x.detail) console.log("   (no Decisions entry: build one from the state file, and ask the lead to write it)");
      }
      process.exit(0);
    }
  }
  await sleep(POLL_MS);
}
