#!/usr/bin/env node
// sweep: open orchestrate runs whose agents look lost, stuck or paused. Daily runs it every hour.
//   sweep [--json]
// One line per finding; nothing printed (exit 0) when every run looks fine.
//   lost     the run's lead pane is gone
//   stuck    an agent of the run was waiting on a prompt at this sweep and the one before
//            (so for an hour or more, when daily sweeps hourly)
//   stalled  the lead is idle, units are still open, and state.md hasn't changed in 2 hours
//   paused   the run was punted more than a day ago: still wanted?
// The last sweep's statuses live in <state>/sweep.json, to tell a long wait from a short one.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadRuns } from "./lib/workflow.js";
import { listAgents } from "./agents.js";
import { stateHome, exec } from "./lib/host.js";

// The prompt an agent is sitting at, read from its screen; null when none shows (Rex's status
// can say blocked for a pane that is idle).
async function promptOn(session, block) {
  const r = await exec("rex", ["capture", "-s", session, "-b", block]);
  const lines = r.stdout.split("\n").map((l) => l.trim()).filter(Boolean).slice(-15);
  if (!lines.some((l) => /esc to cancel|enter to confirm|do you want|\(y\/n\)/i.test(l))) return null;
  return lines.find((l) => /\?$|trust|allow|permission|do you want/i.test(l)) ?? lines[0];
}

const STALL_MS = 2 * 3600_000, PAUSE_MS = 24 * 3600_000;
const memo = join(stateHome(), "sweep.json");
const before = (() => { try { return JSON.parse(readFileSync(memo, "utf8")); } catch { return {}; } })();
const ago = (ms) => (ms < 3600_000 ? `${Math.round(ms / 60000)}m` : `${Math.round(ms / 3600_000)}h`);

const runs = (await loadRuns()).filter((r) => !r.closed);
const agents = await listAgents();
const now = Date.now(), seen = {}, found = [];
for (const r of runs) {
  const head = /\*\*Rex session:\*\*\s*(\S+)\s*\((session:[^)]+)\)[^\n]*?lead (block:[\w-]+)/.exec(r.text ?? "");
  if (!head) continue;
  const [, label, session, lead] = head;
  const mine = agents.filter((a) => a.space === session);
  const add = (kind, what, block = lead) => found.push({ run: r.name, session: label, kind, what, block });
  const punted = /^\*\*Punted:\*\*\s*(.*)$/m.exec(r.text);
  if (punted) {
    if (now - r.mtime > PAUSE_MS) add("paused", `punted ${ago(now - r.mtime)} ago: ${punted[1].trim().slice(0, 100)}`);
    continue;
  }
  const leadNow = mine.find((a) => a.pane === lead);
  if (!leadNow) { add("lost", "the lead's pane is gone"); continue; }
  for (const a of mine) {
    seen[a.pane] = a.status;
    if (a.status !== "blocked" || before[a.pane] !== "blocked") continue;
    const prompt = await promptOn(session, a.pane);
    if (prompt) add("stuck", `${a.pane === lead ? "lead" : a.title || "a worker"} has sat at a prompt since the last sweep: "${prompt.slice(0, 80)}"`, a.pane);
  }
  const open = (r.units ?? []).filter((u) => ["working", "waiting", "needs-you", "ready"].includes(u.word));
  if (["idle", "done"].includes(leadNow.status) && open.length && now - r.mtime > STALL_MS) {
    add("stalled", `lead idle, ${open.length} unit${open.length > 1 ? "s" : ""} open, state.md untouched for ${ago(now - r.mtime)}`);
  }
}
mkdirSync(stateHome(), { recursive: true });
writeFileSync(memo, JSON.stringify(seen));
if (process.argv.includes("--json")) console.log(JSON.stringify(found, null, 2));
else for (const f of found) console.log(`${f.kind.padEnd(8)}${f.session}  ${f.what}  (${f.block})`);
