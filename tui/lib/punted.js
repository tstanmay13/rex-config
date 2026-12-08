// punted.js: runs you've punted (lowered in priority). A punted lead stays on the board, but
// never comes into the slot column by itself and doesn't count as needing you.
// Two ways to punt, so both you and the lead can: `p` on the board lists the run in
// punted.json; a lead told to punt itself writes a "**Punted:** <why>" line in its state.md,
// and removes the line to unpunt. Either one punts the run.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { stateHome } from "./host.js";

const FILE = () => join(stateHome(), "punted.json");
const LINE = /^\*\*Punted:\*\*.*\n?/m;

// The reason a run's state.md gives for punting it, or null.
export const puntedBy = (text = "") => LINE.exec(text)?.[0].replace(/^\*\*Punted:\*\*\s*/, "").trim() ?? null;

function listed() {
  try { return new Set(JSON.parse(readFileSync(FILE(), "utf8"))); } catch { return new Set(); }
}

// Every punted run: those in punted.json, plus `runs` ({ run, text } from listRuns) whose
// state.md says so.
export function loadPunted(runs = []) {
  const p = listed();
  for (const r of runs) if (puntedBy(r.text) != null) p.add(r.run);
  return p;
}

// Punts the run, or unpunts it if it already was (by either way). Unpunting also takes the
// line out of its state.md (`runs` gives the path). Returns true when it is now punted.
export function togglePunt(run, runs = []) {
  const p = listed();
  const r = runs.find((x) => x.run === run);
  const byLead = r && puntedBy(r.text) != null;
  const now = !(p.has(run) || byLead);
  if (now) p.add(run); else p.delete(run);
  mkdirSync(stateHome(), { recursive: true });
  writeFileSync(FILE(), JSON.stringify([...p].sort(), null, 1));
  if (!now && byLead && r.path) {
    try { writeFileSync(r.path, readFileSync(r.path, "utf8").replace(LINE, "")); } catch {}
  }
  return now;
}
