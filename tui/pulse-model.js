// pulse-model.js: the pulse panel under the board, as pure functions. It shows what is going
// on that doesn't need you yet: which agents are working and on what, a timeline per run, the
// runs' open PRs with what GitHub says about each, and a feed of what changed. No I/O here,
// so it can be tested (test/pulse-model.test.mjs).

import { ownRecord, needsYou } from "./workstation-model.js";
import { changes } from "./lib/activity.js";

// ---------- agents ----------

// An agent's role in its run: "lead" for the lead, else the suffix orchestrate gives a
// worker's title ("<run>-u3" -> "u3"), else its window's label.
export function roleOf(agent, row) {
  if (agent.address === row.block) return "lead";
  const t = agent.title ?? "";
  if (t.startsWith(`${row.run}-`)) return t.slice(row.run.length + 1);
  // Orchestrate titles a worker "<date>-<ticket>-<role>"; the run name may say more.
  const m = /^\d{4}-\d{2}-\d{2}-.+-([^-\s]+)$/.exec(t) ?? /^\d{4}-\d{2}-\d{2}-.+-([^-\s]+)$/.exec(agent.windowLabel ?? "");
  if (m) return m[1];
  return agent.windowLabel || agent.tab_name || "agent";
}

// "wait" (on you), "work" or "idle", from Claude's own status record. A lead also waits when
// its run lists something for you (needsYou), unless the run is punted. The record stays
// "working" while only a background shell or monitor runs after the turn ended, so
// `running` (false when the screen shows no running turn) overrules it.
export function agentState(agent, row, running) {
  if (agent.address === row.block && needsYou(row)) return "wait";
  const r = ownRecord(agent.records);
  if (r?.state === "blocked") return "wait";
  if (r?.state === "working") return running === false ? "idle" : "work";
  return "idle";
}

// What a working agent is doing, from the bottom of its screen: its last "⏺" line, a tool
// call ("⏺ Bash(npm test)" -> "Bash npm test") or what it last said, else the last recap,
// else "". The spinner line is no use: its verb is a random word ("Flummoxing…").
export function doingFrom(screen = "") {
  const lines = screen.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 80); i--) {
    const m = /^⏺\s+(.+)$/.exec(lines[i]);
    if (!m) continue;
    const t = m[1].trim();
    const tool = /^([A-Z][\w ]*?)\((.*?)\)?$/.exec(t);
    return tool ? `${tool[1]} ${tool[2]}`.trim() : t;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^※ recap:\s*(.+?)(?:\s*\(turn off recaps.*)?$/.exec(lines[i]);
    if (m) return m[1];
  }
  return "";
}

// The agents of every open run: [{ block, run, short, lead, role, state, since, note }].
// rows: boardRows(); agents: listAgents(); running: block -> whether its screen shows a turn
// running (see agentState). Waiting agents first, then working, then idle.
export function agentRows(rows = [], agents = [], running = {}) {
  const RANK = { wait: 0, work: 1, idle: 2 };
  const out = [];
  for (const r of rows) {
    for (const a of agents.filter((x) => x.space === r.session_id)) {
      const rec = ownRecord(a.records);
      out.push({
        block: a.address, run: r.run, short: r.short, lead: r.block, role: roleOf(a, r),
        state: agentState(a, r, running[a.address]), since: Date.parse(rec?.updated_at ?? "") || 0, note: rec?.msg ?? "",
      });
    }
  }
  return out.sort((a, b) => RANK[a.state] - RANK[b.state] || a.short.localeCompare(b.short) || (a.role === "lead" ? -1 : b.role === "lead" ? 1 : a.role.localeCompare(b.role)));
}

// The status log lines to append: one per agent whose state changed since `last`
// (block -> state), and "gone" for agents that went away. Returns { lines, last }.
export function statusChanges(last = {}, agents = [], at = Date.now()) {
  const lines = [], now = {};
  for (const a of agents) {
    now[a.block] = a.state;
    if (last[a.block] !== a.state) lines.push({ at, run: a.run, role: a.role, block: a.block, state: a.state });
  }
  for (const [block, state] of Object.entries(last)) {
    if (!(block in now) && state !== "gone") lines.push({ at, block, run: null, role: null, state: "gone" });
  }
  return { lines, last: now };
}

// ---------- timeline ----------

const WORST = { wait: 3, work: 2, idle: 1, gone: 0 };

// Each run's state over the last `span` ms in `width` slices, oldest first: per slice the
// worst state of any of its agents at any point in that slice ("wait" > "work" > "idle"), or
// null when none of its agents were known. log: status log lines, oldest first.
export function timeline(log = [], runs = [], now = Date.now(), width = 40, span = 2 * 3600_000) {
  const start = now - span, step = span / width;
  const out = {};
  for (const run of runs) {
    const blocks = new Set(log.filter((l) => l.run === run).map((l) => l.block));
    const slices = Array(width).fill(null);
    for (const b of blocks) {
      const mine = log.filter((l) => l.block === b);
      // The block's state as each slice opens, then every change inside it.
      let i = 0, cur = null;
      for (let s = 0; s < width; s++) {
        const from = start + s * step, to = from + step;
        while (i < mine.length && mine[i].at <= from) cur = mine[i++].state;
        let worst = cur;
        while (i < mine.length && mine[i].at < to) {
          cur = mine[i++].state;
          if (WORST[cur] > (WORST[worst] ?? -1)) worst = cur;
        }
        if (worst && worst !== "gone" && WORST[worst] > (WORST[slices[s]] ?? -1)) slices[s] = worst;
      }
    }
    out[run] = slices;
  }
  return out;
}

// Which slice an event at `at` falls in, or -1 outside the window.
export function sliceOf(at, now, width, span = 2 * 3600_000) {
  const s = Math.floor((at - (now - span)) / (span / width));
  return s >= 0 && s < width ? s : -1;
}

// ---------- waits ----------

const startOfDay = (now) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };

// How long leads waited on you today: the median of every finished wait that ended today,
// plus waits still open. Returns ms, or null with no waits.
export function medianWait(log = [], now = Date.now()) {
  const day = startOfDay(now), open = {}, waits = [];
  for (const l of log) {
    if (l.role !== "lead" && l.state !== "gone") continue;
    if (l.state === "wait") { open[l.block] ??= l.at; continue; }
    if (open[l.block] != null) {
      if (l.at >= day) waits.push(l.at - Math.max(open[l.block], day));
      delete open[l.block];
    }
  }
  for (const t of Object.values(open)) waits.push(now - Math.max(t, day));
  if (!waits.length) return null;
  waits.sort((a, b) => a - b);
  const m = waits.length >> 1;
  return waits.length % 2 ? waits[m] : (waits[m - 1] + waits[m]) / 2;
}

// ---------- feed ----------

const FEED_KINDS = new Set(["merged", "ready", "needs-you", "verified", "new", "stage"]);

// Feed events for one run between two state.md snapshots (lib/activity.js), plus "opened"
// when a unit gets a PR number. Each: { at, run, kind, pr, text }.
export function runEvents(run, before, after, at) {
  if (!before) return [];
  const ev = changes(before, after, at).filter((e) => FEED_KINDS.has(e.kind))
    .map((e) => ({ at, run, kind: e.kind, pr: e.pr, text: `${unitTag(e.unit)}${e.text}` }));
  for (const [id, u] of Object.entries(after.units ?? {})) {
    const b = before.units?.[id];
    if (b && u.pr && !b.pr) ev.push({ at, run, kind: "opened", pr: u.pr, text: `${unitTag(u.name)}opened #${u.pr}` });
  }
  return ev;
}
const unitTag = (name = "") => (name ? `${name.split(/\s+/)[0]} ` : "");

// Feed events from GitHub verdicts (lib/merge.js) changing: checks starting to fail, or a PR
// becoming yours to merge.
export function prEvents(before = {}, after = {}, at = Date.now(), runOf = () => "") {
  const ev = [];
  for (const [pr, v] of Object.entries(after)) {
    const b = before[pr];
    if (!b || !v) continue;
    const failing = (x) => /check.* failing/.test(x?.why ?? "");
    if (failing(v) && !failing(b)) ev.push({ at, run: runOf(pr), kind: "ci", pr, text: `#${pr} ${v.why.match(/\d+ checks? failing/)?.[0] ?? "checks failing"}` });
    if (v.state === "merge" && b.state !== "merge") ev.push({ at, run: runOf(pr), kind: "mergeable", pr, text: `#${pr} is yours to merge` });
    if (v.state === "merged" && b.state !== "merged") ev.push({ at, run: runOf(pr), kind: "merged", pr, text: `#${pr} merged` });
  }
  return ev;
}

// Agent changes worth a line: a worker finishing, any agent starting to wait on you.
export function agentEvents(before = {}, agents = [], at = Date.now()) {
  const ev = [];
  for (const a of agents) {
    const b = before[a.block];
    if (!b || b === a.state) continue;
    if (a.state === "wait") ev.push({ at, run: a.run, kind: "asking", pr: null, text: `${a.role} is waiting on you` });
    else if (b === "work" && a.state === "idle" && a.role !== "lead") ev.push({ at, run: a.run, kind: "finished", pr: null, text: `${a.role} finished` });
  }
  return ev;
}

// Merged today, from the feed.
export const mergedToday = (feed = [], now = Date.now()) =>
  new Set(feed.filter((e) => e.kind === "merged" && e.at >= startOfDay(now)).map((e) => `${e.run}#${e.pr ?? e.text}`)).size;

// ---------- layout ----------

// How many lines each section gets in `height`: the footer always (2 with its rule), then
// each section's heading and lines in order agents, timeline, prs, feed. When everything
// doesn't fit, agents, timeline and prs are capped (6, 6, 5) and the feed shrinks first; room
// left after that goes back to the capped sections. want: line counts without headings.
export function layout(want, height) {
  const keys = ["agents", "timeline", "prs", "feed"];
  const caps = { agents: 6, timeline: 6, prs: 5, feed: Infinity };
  let room = Math.max(0, height - 2);
  const got = {};
  for (const k of keys) {
    const n = Math.min(want[k] ?? 0, caps[k]);
    if (!n || room < 2) { got[k] = 0; continue; }
    got[k] = Math.min(n, room - 1);
    room -= got[k] + 1;
  }
  for (const k of keys) {
    if (!got[k] || room <= 0) continue;
    const more = Math.min((want[k] ?? 0) - got[k], room);
    got[k] += more;
    room -= more;
  }
  return got;
}
