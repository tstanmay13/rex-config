// Orchestrators and "for you" in Rex, in place of Herdr's Agents-list section and pills.
//
// Each orchestrate run's lead pane (its orchestrator) reports a status record of its own to
// Rex: "⚑ 2 for you · ✓ 1 to approve", as an OSC 7501 child record (id=orchestrate) beside
// Claude Code's own. Rex then lists those panes in its Activity sidebar (group by priority)
// with the message, badges their tabs, counts them on the Dock and notifies once per change.
// When nothing is waiting, the record is cleared.
//
// The notifier calls publish() on every pass. `node tui/orchestrators.js --json` prints the
// For-you items with the pane to jump to, for the "For You…" palette action.
import { openSync, writeSync, closeSync } from "node:fs";
import { exec } from "./lib/host.js";
import { listAgents } from "./agents.js";
import { loadRuns, mapAgents } from "./lib/workflow.js";

const RECORD = "orchestrate";
const slugOf = (run) => run.replace(/^\d{4}-\d{2}-\d{2}-/, "");

// ---------- pure ----------

// The pill text for a run's counts, or null when nothing is waiting.
export function pillText({ ready = 0, need = 0 } = {}) {
  const bits = [];
  if (need) bits.push(`⚑ ${need} for you`);
  if (ready) bits.push(`✓ ${ready} to approve`);
  return bits.length ? bits.join(" · ") : null;
}

// The OSC 7501 report for a pill: blocked while something waits, else clear.
// "Needs you" outranks "to approve", so it reports as a question; approvals alone as permission.
export function statusSequence(flag) {
  const text = pillText(flag);
  if (!text) return `\x1b]7501;id=${RECORD}:state=clear\x1b\\`;
  const kind = flag.need ? "question" : "permission";
  const msg = Buffer.from(text, "utf8").toString("base64");
  return `\x1b]7501;id=${RECORD}:state=blocked:kind=${kind}:app=orchestrate:msg=${msg}\x1b\\`;
}

// run name -> its orchestrator agent. Leads come from workflow.js's mapAgents (the first agent
// tab of the session holding the run's workers). A run with no placed lead falls back to the
// first agent of a session whose label names the run, e.g. session "dev-rehearsal-orch" for
// run "2026-11-06-dev-rehearsal".
export function leadsByRun(agents, mapped, runNames) {
  const leads = {};
  for (const a of agents) {
    const m = mapped[a.address];
    if (m?.role === "lead" && !leads[m.run]) leads[m.run] = a;
  }
  for (const run of runNames) {
    if (leads[run]) continue;
    const slug = slugOf(run);
    const first = agents
      .filter((a) => a.space_name && (a.space_name === slug || a.space_name.startsWith(`${slug}-`) || a.space_name === run))
      .sort((x, y) => x.tab_index - y.tab_index)[0];
    if (first) leads[run] = first;
  }
  return leads;
}

// ---------- I/O ----------

async function ttyOf(pid) {
  if (!pid) return null;
  const r = await exec("ps", ["-o", "tty=", "-p", String(pid)]);
  const tty = r.stdout.trim();
  return r.code === 0 && /^ttys\d+$/.test(tty) ? `/dev/${tty}` : null;
}

// Write a report to the pane's terminal. One write, so the sequence goes out whole.
async function report(agent, seq) {
  const dev = await ttyOf(agent.pid);
  if (!dev) return false;
  let fd;
  try {
    fd = openSync(dev, "w");
    writeSync(fd, seq);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function findLeads() {
  const agents = await listAgents();
  if (!agents.length) return { agents, leads: {} };
  const runs = await loadRuns();
  const mapped = mapAgents(agents, (a) => a.cwd, runs);
  const byRun = {};
  for (const [addr, m] of Object.entries(mapped)) byRun[addr] = { ...m, run: m.run?.name ?? m.run };
  return { agents, leads: leadsByRun(agents, byRun, runs.map((r) => r.name)) };
}

// What Rex holds for a pane's orchestrate record: its message, "" if absent, null if unknown.
async function currentPill(agent) {
  const r = await exec("rex", ["block", "call", "-s", agent.space, "-b", agent.address, "program_status"]);
  if (r.code !== 0) return null;
  try {
    const rec = (JSON.parse(r.stdout).records ?? []).find((x) => x.id === RECORD);
    return rec ? rec.msg ?? "" : "";
  } catch { return null; }
}

// Report each run's pill on its orchestrator, comparing with what Rex holds rather than with
// what was sent, so a pill that Claude Code or a restart cleared is put back on the next pass.
export async function publish(flags) {
  const { leads } = await findLeads();
  for (const [run, agent] of Object.entries(leads)) {
    const want = pillText(flags[run] ?? {}) ?? "";
    if ((await currentPill(agent)) === want) continue;
    await report(agent, statusSequence(flags[run] ?? {}));
  }
  return leads;
}

// ---------- CLI: items for the "For You…" picker ----------

if (process.argv[1]?.endsWith("orchestrators.js") && process.argv.includes("--json")) {
  const { readdir, readFile, stat } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { homedir } = await import("node:os");
  const { forYouByRun } = await import("./board-model.js");
  const roots = process.env.REX_CONFIG_RUNS?.split(":") ?? [join(homedir(), ".config/agent-orchestrate/runs"), join(homedir(), ".claude/orchestrate/runs")];
  const runs = [];
  for (const root of roots) {
    for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      const p = join(root, e.name, "state.md");
      const s = await stat(p).catch(() => null);
      if (e.isDirectory() && s) runs.push({ run: e.name, path: p, mtime: s.mtimeMs / 1000, text: await readFile(p, "utf8") });
    }
  }
  const byRun = forYouByRun(runs.sort((a, b) => b.mtime - a.mtime));
  const { leads } = await findLeads();
  const items = [];
  for (const [run, list] of Object.entries(byRun)) {
    const lead = leads[run];
    for (const x of list) {
      items.push({
        run: slugOf(run), word: x.word, text: [x.unit, x.ask].filter(Boolean).join(": ") || x.key, pr: x.pr ?? null, url: x.url ?? null,
        session_id: lead?.space ?? null, block_id: lead?.address ?? null,
      });
    }
  }
  console.log(JSON.stringify(items));
}
