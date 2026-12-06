#!/usr/bin/env node
// One-time, idempotent migration: copies cached sprites and box XP from Herdr's
// data directory into rex-config's data directory, and copies box state from
// Herdr's shared.json into rex-config's shared.json.
//
// Picks (which pane got which Pokemon) are keyed by Herdr pane id, which has
// no meaning in Rex. The box.sessions map (session name -> line/role/run) is
// the durable identity, so picks are dropped. The box (xp, credited, sessions)
// is copied in full.

import { mkdirSync, cpSync, readdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { shared, setShared, appHome } from "./lib/host.js";

const HERDR_DATA = join(homedir(), ".config/herdr-app/data/pokemon-agents/sprites");
const HERDR_SHARED = join(homedir(), ".config/herdr-app/shared.json");
const REX_SPRITES = join(appHome(), "data/pokemon-agents/sprites");

function readHerdrShared() {
  try {
    return JSON.parse(readFileSync(HERDR_SHARED, "utf8"));
  } catch {
    return {};
  }
}

export function migrate() {
  const counts = { spritesCopied: 0, spritesSkipped: 0, boxCopied: false, picksDropped: 0, picksDroppedReason: "" };

  // 1. Copy sprite folders (skip existing)
  if (existsSync(HERDR_DATA)) {
    mkdirSync(REX_SPRITES, { recursive: true });
    const folders = readdirSync(HERDR_DATA, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const folder of folders) {
      const dest = join(REX_SPRITES, folder.name);
      if (existsSync(dest)) {
        counts.spritesSkipped++;
        continue;
      }
      cpSync(join(HERDR_DATA, folder.name), dest, { recursive: true });
      counts.spritesCopied++;
    }
  }

  // 2. Copy box XP (only if not already present in rex-config's shared.json)
  const existing = shared("pokemon-agents.box");
  if (!existing || (typeof existing === "object" && Object.keys(existing.xp ?? {}).length === 0)) {
    const herdr = readHerdrShared();
    const box = herdr["pokemon-agents.box"];
    if (box && typeof box === "object" && Object.keys(box.xp ?? {}).length > 0) {
      setShared("pokemon-agents.box", box);
      counts.boxCopied = true;
    }
  }

  // 3. Picks: Herdr pane ids are opaque hex strings with no Rex equivalent.
  //    The box.sessions map already preserves session-name -> line mappings,
  //    which is how assign() finds boxed lines for new agents. Dropping picks.
  const herdr = readHerdrShared();
  const picks = herdr["pokemon-agents"];
  if (picks && typeof picks === "object" && picks.panes) {
    counts.picksDropped = Object.keys(picks.panes).length;
    counts.picksDroppedReason = "Herdr pane ids have no Rex equivalent; box.sessions preserves the meaningful identity (session name -> line)";
  }

  return counts;
}

// Run directly
if (process.argv[1] && process.argv[1].endsWith("pokemon-migrate.js")) {
  const c = migrate();
  console.log(`Sprites copied: ${c.spritesCopied}, skipped (already exist): ${c.spritesSkipped}`);
  console.log(`Box XP copied: ${c.boxCopied}`);
  if (c.picksDropped > 0) {
    console.log(`Picks dropped: ${c.picksDropped} (${c.picksDroppedReason})`);
  }
}
