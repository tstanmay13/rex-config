#!/usr/bin/env node
// sweep: open orchestrate runs whose agents look lost, stuck or paused. Daily runs it every hour.
//   sweep [--json]
// One line per finding; nothing printed (exit 0) when every run looks fine.
//   lost     the run's lead pane is gone
//   stuck    an agent of the run was waiting on a prompt at this sweep and the one before
//            (so for an hour or more, when daily sweeps hourly)
//   trust    a pane sits at Claude Code's folder-trust prompt, or exited because it wasn't
//            answered. Flagged on first sight: nobody answers it, so it never clears itself.
//   stalled  the lead is idle, units are still open, and state.md hasn't changed in 2 hours
//   paused   the run was punted more than a day ago: still wanted?
//   closed   the run is closed but its Rex session is still open: `ws close <slug>` ends it
// The last sweep's statuses live in <state>/sweep.json, to tell a long wait from a short one.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadRuns } from "./lib/workflow.js";
import { workOnly } from "./lib/workonly.js";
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

const HEAD = /\*\*Rex session:\*\*\s*(\S+)\s*\((session:[^)]+)\)[^\n]*?lead (block:[\w-]+)/;
const all = await workOnly(await loadRuns()), runs = all.filter((r) => !r.closed);
const agents = await listAgents();
const now = Date.now(), seen = {}, found = [];
const live = new Set((JSON.parse((await exec("rex", ["ls", "--json"])).stdout || "{}").sessions ?? []).map((x) => x.session_id));
for (const r of all.filter((x) => x.closed)) {
  const head = HEAD.exec(r.text ?? "");
  if (head && live.has(head[2])) found.push({ run: r.name, session: head[1], kind: "closed", what: `run closed but its session is still open; \`ws close ${head[1]}\` ends it`, block: head[3] });
}
for (const r of runs) {
  const head = HEAD.exec(r.text ?? "");
  if (!head) continue;
  const [, label, session, lead] = head;
  const mine = agents.filter((a) => a.space === session);
  const add = (kind, what, block = lead) => found.push({ run: r.name, session: label, kind, what, block });
  const punted = /^\*\*Punted:\*\*\s*(.*)$/m.exec(r.text);
  if (punted) {
    if (now - r.mtime > PAUSE_MS) add("paused", `punted ${ago(now - r.mtime)} ago: ${punted[1].trim().slice(0, 100)}`);
    continue;
  }
  // Every pane, Claude or not: a pane that exited at the trust prompt runs no agent any more.
  const panes = JSON.parse((await exec("rex", ["block", "ls", "-s", session, "--json"])).stdout || "{}").blocks ?? [];
  for (const b of panes) {
    const screen = (await exec("rex", ["capture", "-s", session, "-b", b.block_id])).stdout;
    if (!/folder isn't trusted|Yes, I trust this folder/.test(screen)) continue;
    const dir = /Accessing workspace:\s*\n\s*(\S+)\s*\n\s*(\S*)/.exec(screen);
    const where = dir ? ` for ${dir[1]}${dir[2] && !/[:.]$/.test(dir[2]) ? dir[2] : ""}` : "";
    add("trust", `${b.label} is stuck at the folder-trust prompt${where}; reopen it in a worktree`, b.block_id);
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
