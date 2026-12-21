// punted.js: runs you've punted (lowered in priority). A punted lead stays on the board, but
// never comes into the slot column by itself and doesn't count as needing you.
// Two ways to punt, so both you and the lead can: `p` on the board lists the run in
// punted.json; a lead told to punt itself writes a "**Punted:** <why>" line in its state.md,
// and removes the line to unpunt. Either one punts the run.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { stateHome } from "./host.js";

const FILE = () => join(stateHome(), "punted.json");
// A lead marks its run punted in state.md with a "**Punted:** <why>" line, or (as leads also
// write it) a "**Paused:**" line or a "## Punted" / "## Paused" section, up to the next heading.
const LINE = /^\*\*(?:Punted|Paused):\*\*.*\n?/m;
const SECTION = /^## (?:Punted|Paused)\s*\n[\s\S]*?(?=^## |(?![\s\S]))/m;

// The reason a run's state.md gives for punting it, or null.
export function puntedBy(text = "") {
  const l = LINE.exec(text);
  if (l) return l[0].replace(/^\*\*(?:Punted|Paused):\*\*\s*/, "").trim();
  const s = SECTION.exec(text);
  return s ? s[0].replace(/^## \w+\s*\n/, "").trim().split("\n")[0] : null;
}
// The line that stops the whole run, for saying how long it has been stopped: the punt line or
// section above, or "**Paused (who, when):**" as daily writes it. That one stops the run without
// hiding it, since a lead may still carry an exception (an "**Exception …:**" line) for one PR.
// An item-level note ("**Punted by Kim, 14 Dec: …**") stops nothing. Null when nothing stops it.
const QUALIFIED = /^\*\*Paused \([^)\n]*\):\*\*.*$/m;
export function stoppedLine(text = "") {
  const l = LINE.exec(text) ?? QUALIFIED.exec(text);
  if (l) return l[0].trim();
  const s = SECTION.exec(text);
  return s ? s[0].trim().split("\n").slice(0, 2).join(" ") : null;
}

// The day a stop line gives ("16 Dec", "Dec 16", "16 Dec 2026"), the first one it names; a date
// without a year that would be in the future is last year's. Null when it names no day.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export function stoppedSince(line = "", now = new Date()) {
  const mon = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
  const m = new RegExp(`\\b(\\d{1,2}) ${mon}(?:,? (\\d{4}))?\\b|\\b${mon} (\\d{1,2})(?:,? (\\d{4}))?\\b`, "i").exec(line ?? "");
  if (!m) return null;
  const day = Number(m[1] ?? m[5]), month = MONTHS.indexOf((m[2] ?? m[4]).slice(0, 3).toLowerCase()), year = m[3] ?? m[6];
  if (year) return new Date(Number(year), month, day);
  const d = new Date(now.getFullYear(), month, day);
  return d > now ? new Date(now.getFullYear() - 1, month, day) : d;
}

const unmark = (text) => text.replace(LINE, "").replace(SECTION, "");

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
    try { writeFileSync(r.path, unmark(readFileSync(r.path, "utf8"))); } catch {}
  }
  return now;
}
