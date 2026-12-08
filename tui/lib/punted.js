// punted.js: runs you've punted (lowered in priority) from the board. A punted lead stays on the
// board, but never comes into the slot column by itself and doesn't count as needing you.
// Stored as a list of run names in punted.json, so the board, pulse and placeholder agree.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { stateHome } from "./host.js";

const FILE = () => join(stateHome(), "punted.json");

export function loadPunted() {
  try { return new Set(JSON.parse(readFileSync(FILE(), "utf8"))); } catch { return new Set(); }
}

// Punts the run, or unpunts it if it already was. Returns true when it is now punted.
export function togglePunt(run) {
  const p = loadPunted();
  const now = !p.has(run);
  if (now) p.add(run); else p.delete(run);
  mkdirSync(stateHome(), { recursive: true });
  writeFileSync(FILE(), JSON.stringify([...p].sort(), null, 1));
  return now;
}
