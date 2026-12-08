#!/usr/bin/env node
// pulse.js: the panel under the board. The board shows what needs you; this shows what is
// going on that doesn't need you yet:
//
//   AGENTS    the agents waiting or working in open runs, and what each is doing
//   TIMELINE  each run over the last two hours: █ working, ! waiting on you, ▁ idle;
//             ↑ a PR opened, ✓ one merged
//   PRS       the runs' open PRs and what GitHub says about each (lib/merge.js)
//   FEED      what changed, newest first
//   footer    merged today · working now · median wait on you today
//
// Hover over a line for its detail in the footer. Double-click an agent or run to bring its
// lead into the slot column; double-click a PR to open it. History lives in
// ~/.local/state/rex-config/pulse-*.jsonl, so the timeline and the waits survive restarts.
//
// Usage: node tui/pulse.js   (the workstation opens it; q quits)

import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { stateHome, exec } from "./lib/host.js";
import { loadPunted } from "./lib/punted.js";
import { listAgents } from "./agents.js";
import { listRuns } from "./runs.js";
import { forYouByRun, buildRunView } from "./board-model.js";
import { findLeads, boardRows, ago, turnRunning, ownRecord } from "./workstation-model.js";
import { tables, orchWord, prNumber, forYouSection } from "./lib/state.js";
import { snapshot } from "./lib/activity.js";
import { mergeVerdict } from "./lib/merge.js";
import {
  agentRows, statusChanges, timeline, sliceOf, medianWait, runEvents, prEvents, agentEvents,
  mergedToday, layout, doingFrom,
} from "./pulse-model.js";

const NODE = process.execPath;
const BOARD = new URL("./workstation.js", import.meta.url).pathname;
const POLL_MS = 3000, GH_MS = 60_000, CAPTURE_MS = 20_000, KEEP_MS = 7 * 86400_000, SPAN = 2 * 3600_000;
const C = {
  text: "\x1b[38;2;205;214;244m", dim: "\x1b[38;2;108;112;134m", peach: "\x1b[38;2;250;179;135m",
  green: "\x1b[38;2;166;227;161m", yellow: "\x1b[38;2;249;226;175m", blue: "\x1b[38;2;137;180;250m",
  mauve: "\x1b[38;2;203;166;247m", red: "\x1b[38;2;243;139;168m", surface: "\x1b[38;2;69;71;90m",
  bold: "\x1b[1m", off: "\x1b[0m",
};

const FILES = {
  status: () => join(stateHome(), "pulse-status.jsonl"),
  feed: () => join(stateHome(), "pulse-events.jsonl"),
  snap: () => join(stateHome(), "pulse-snap.json"),
};

// ---------- state ----------
let cols = process.stdout.columns || 60, rows = process.stdout.rows || 20;
let agents = []; // agentRows()
let leadRows = []; // boardRows()
let raw = new Map(); // block -> listAgents() row, for captures
let statusLog = readJsonl(FILES.status());
let feed = readJsonl(FILES.feed());
let snaps = readJson(FILES.snap()) ?? {};
let lastState = lastStates(statusLog);
let prs = []; // [{ run, short, lead, pr, unit, repo }]
let verdicts = {}; // pr -> lib/merge.js verdict
const repos = {}; // run -> "owner/name" or null
const doing = {}; // block -> { text, running, at }: from its screen
let readBefore = new Set(); // blocks whose screen had been read by the last poll
let hover = null;
let lineMap = []; // screen row -> { lead, url, detail }
let lastFrame = [];

function readJsonl(path) {
  try {
    const cut = Date.now() - KEEP_MS;
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && x.at >= cut);
    writeAtomic(path, lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : ""));
    return lines;
  } catch { return []; }
}
function readJson(path) { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } }
function writeAtomic(path, text) { mkdirSync(stateHome(), { recursive: true }); writeFileSync(`${path}.tmp`, text); renameSync(`${path}.tmp`, path); }
function append(path, list, items) {
  if (!items.length) return;
  list.push(...items);
  mkdirSync(stateHome(), { recursive: true });
  appendFileSync(path, items.map((x) => JSON.stringify(x)).join("\n") + "\n");
}
// The last known state of each block, from the log, so a restart doesn't log everything again.
function lastStates(log) {
  const out = {};
  for (const l of log) { if (l.state === "gone") delete out[l.block]; else out[l.block] = l.state; }
  return out;
}

async function repoOf(dirs) {
  for (const d of dirs) {
    if (!d) continue;
    const r = await exec("git", ["-C", d, "remote", "get-url", "origin"], { timeout: 5000 });
    const m = r.code === 0 && /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(r.stdout);
    if (m) return m[1];
  }
  return null;
}

// ---------- polling ----------
let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const [runs, list] = await Promise.all([listRuns(), listAgents()]);
    raw = new Map(list.map((a) => [a.address, a]));
    leadRows = boardRows(findLeads(runs, list), forYouByRun(runs), {}, loadPunted(runs));
    const now = Date.now();
    // Until an agent's screen has been read, keep what the log last said, so a restart doesn't
    // log every quiet agent as working and then as finished.
    // Read `doing` once: captures finish in the background, mid-poll.
    const read = Object.fromEntries(Object.entries(doing));
    const running = Object.fromEntries(list.map((a) => [a.address, read[a.address] ? read[a.address].running : lastState[a.address] === "idle" ? false : undefined]));
    const next = agentRows(leadRows, list, running);
    // A change that only comes from reading a screen for the first time isn't news.
    const fresh = new Set(Object.keys(read).filter((b) => !readBefore.has(b)));
    append(FILES.feed(), feed, agentEvents(lastState, next.filter((a) => !fresh.has(a.block)), now));
    readBefore = new Set(Object.keys(read));
    const sc = statusChanges(lastState, next, now);
    append(FILES.status(), statusLog, sc.lines);
    lastState = sc.last;
    agents = next;

    // state.md changes, against the snapshot saved last time (so a restart replays nothing).
    const open = new Set(leadRows.map((r) => r.run));
    const ev = [];
    const wanted = [];
    for (const r of runs.filter((x) => open.has(x.run))) {
      const t = tables(r.text);
      const snap = snapshot(t.units, forYouSection(r.text), orchWord, prNumber);
      ev.push(...runEvents(r.run, snaps[r.run], snap, now));
      snaps[r.run] = snap;
      const row = leadRows.find((x) => x.run === r.run);
      for (const u of buildRunView(r).rows) {
        if (u.pr && !["merged", "dropped", "closed"].includes(u.word)) wanted.push({ run: r.run, short: row.short, lead: row.block, pr: u.pr, unit: u.tag || u.name });
      }
      if (!(r.run in repos)) repos[r.run] = await repoOf([row.agent?.cwd, ...t.units.map((u) => u.worktree).filter((w) => w?.startsWith("/"))]);
    }
    append(FILES.feed(), feed, ev);
    writeAtomic(FILES.snap(), JSON.stringify(snaps));
    prs = wanted.map((x) => ({ ...x, repo: repos[x.run] })).filter((x) => verdicts[x.pr]?.state !== "merged" && verdicts[x.pr]?.state !== "closed");
    captureSome();
  } catch { /* keep what we have */ } finally { polling = false; }
  render();
}

// What working agents are doing: a few captures per poll, each agent at most every 20s.
let capturing = false;
async function captureSome() {
  if (capturing) return;
  capturing = true;
  try {
    const now = Date.now();
    // Every agent whose record says working: its screen says whether a turn really runs.
    const due = [...raw.values()]
      .filter((a) => ownRecord(a.records)?.state === "working" && now - (doing[a.address]?.at ?? 0) > CAPTURE_MS)
      .sort((a, b) => (doing[a.address]?.at ?? 0) - (doing[b.address]?.at ?? 0))
      .slice(0, 4);
    for (const a of due) {
      const r = await exec("rex", ["capture", "-s", a.space, "-b", a.address], { timeout: 5000 });
      if (r.code !== 0) { doing[a.address] = { text: "", running: undefined, at: Date.now() }; continue; }
      doing[a.address] = { text: doingFrom(r.stdout), running: turnRunning(r.stdout), at: Date.now() };
    }
    for (const b of Object.keys(doing)) if (!raw.has(b)) delete doing[b];
  } finally { capturing = false; }
}

async function askGitHub() {
  const before = { ...verdicts };
  await Promise.all(prs.map(async (x) => {
    const v = await mergeVerdict(x.repo, x.pr).catch(() => null);
    if (v) verdicts[x.pr] = v;
  }));
  const runOf = (pr) => prs.find((x) => x.pr === pr)?.run ?? "";
  append(FILES.feed(), feed, prEvents(before, verdicts, Date.now(), runOf));
  render();
}

// ---------- drawing ----------
const vis = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;
const fit = (s, n) => { const a = [...s]; return a.length > n ? `${a.slice(0, Math.max(0, n - 1)).join("")}…` : s; };
const pad = (s, n) => fit(s, n) + " ".repeat(Math.max(0, n - [...fit(s, n)].length));
const shortOf = (run) => run.replace(/^\d{4}-\d{2}-\d{2}-/, "");
const clock = (t) => new Date(t).toTimeString().slice(0, 5);
const DOT = { wait: `${C.peach}!`, work: `${C.green}●`, idle: `${C.dim}○` };
const fmtMs = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3600_000 ? `${Math.round(ms / 60_000)}m` : `${(ms / 3600_000).toFixed(1)}h`);

function heading(title, right = "") {
  const l = `${C.mauve}${C.bold}${title}${C.off}`;
  return `${l}${" ".repeat(Math.max(1, cols - vis(l) - vis(right) - 1))}${right}${C.off}`;
}

function sections() {
  const busy = agents.filter((a) => a.state !== "idle");
  const n = { wait: 0, work: 0, idle: 0 };
  for (const a of agents) n[a.state]++;
  const agentLines = busy.map((a) => {
    const what = doing[a.block]?.text || a.note || "";
    const right = `${C.dim}${a.since ? ago(a.since) : ""}`;
    const left = `${DOT[a.state]}${C.off} ${C.text}${pad(a.role, 9)}${C.dim}${pad(a.short, 18)}`;
    const room = cols - vis(left) - vis(right) - 3;
    return { s: `${left}${C.text}${pad(what, Math.max(0, room))} ${right}`, item: { lead: a.lead, detail: `${a.short} · ${a.role} · ${what || a.state}` } };
  });
  if (!agentLines.length) agentLines.push({ s: `${C.dim}  nothing running`, item: null });

  const nameW = Math.min(18, Math.max(8, ...leadRows.map((r) => r.short.length)));
  const width = Math.max(10, cols - nameW - 3);
  const now = Date.now();
  const tl = timeline(statusLog, leadRows.map((r) => r.run), now, width, SPAN);
  const GLYPH = { wait: `${C.peach}!`, work: `${C.green}█`, idle: `${C.surface}▁` };
  const tlLines = leadRows.filter((r) => tl[r.run]?.some(Boolean)).map((r) => {
    const cells = tl[r.run].map((s) => (s ? GLYPH[s] : " "));
    for (const e of feed.filter((x) => x.run === r.run && (x.kind === "opened" || x.kind === "merged"))) {
      const i = sliceOf(e.at, now, width, SPAN);
      if (i >= 0) cells[i] = e.kind === "merged" ? `${C.mauve}✓` : `${C.blue}↑`;
    }
    return { s: `${C.dim}${pad(r.short, nameW)} ${cells.join("")}`, item: { lead: r.block, detail: `${r.short}: last 2h` } };
  });

  const prLines = prs.map((x) => {
    const v = verdicts[x.pr];
    const why = !v ? `${C.dim}asking GitHub…` : v.state === "merge" ? `${C.green}you can merge` : v.state === "checks" ? `${C.yellow}checks running` : `${C.peach}${v.why}`;
    const left = `${C.blue}#${x.pr}${C.off} ${C.dim}${pad(x.short, 16)}${C.off}`;
    return { s: `${left} ${fit(why, Math.max(0, cols - vis(left) - 2))}`, item: { url: x.repo ? `https://github.com/${x.repo}/pull/${x.pr}` : null, detail: `#${x.pr} ${x.unit}: ${v?.detail ?? "not checked yet"}` } };
  });

  const COL = { merged: C.mauve, opened: C.blue, ci: C.red, mergeable: C.green, asking: C.peach, "needs-you": C.peach, ready: C.yellow, verified: C.green };
  const feedLines = [...feed].reverse().map((e) => {
    const left = `${C.dim}${clock(e.at)}  ${pad(shortOf(e.run ?? ""), 16)}`;
    return { s: `${left} ${COL[e.kind] ?? C.text}${fit(e.text, Math.max(0, cols - vis(left) - 2))}`, item: { lead: leadRows.find((r) => r.run === e.run)?.block, detail: e.text } };
  });
  if (!feedLines.length) feedLines.push({ s: `${C.dim}  nothing new since pulse started`, item: null });

  const counts = `${n.wait ? `${C.peach}${n.wait} waiting · ` : ""}${C.green}${n.work} working${C.dim} · ${n.idle} idle`;
  return [
    { key: "agents", head: heading("AGENTS", counts), lines: agentLines },
    { key: "timeline", head: heading("TIMELINE", `${C.dim}2h ago … now`), lines: tlLines },
    { key: "prs", head: heading("PRS"), lines: prLines },
    { key: "feed", head: heading("FEED"), lines: feedLines },
  ];
}

function footer() {
  if (hover && lineMap[hover.row]?.detail) return `${C.text}${fit(lineMap[hover.row].detail, cols - 1)}`;
  const w = medianWait(statusLog);
  const working = agents.filter((a) => a.state === "work").length;
  return `${C.dim}${mergedToday(feed)} merged today · ${working} working${w != null ? ` · median wait on you ${fmtMs(w)}` : ""}`;
}

function render() {
  const secs = sections();
  const got = layout(Object.fromEntries(secs.map((s) => [s.key, s.lines.length])), rows);
  const out = [];
  lineMap = [];
  for (const s of secs) {
    if (!got[s.key]) continue;
    out.push(s.head);
    for (const l of s.lines.slice(0, got[s.key])) { out.push(` ${l.s}`); lineMap[out.length] = l.item; }
  }
  while (out.length < rows - 2) out.push("");
  out.length = Math.max(0, rows - 2);
  out.push(`${C.surface}${"─".repeat(cols)}`, footer());
  // Redraw only the lines that changed.
  let buf = "";
  out.forEach((l, i) => { if (lastFrame[i] !== l) buf += `\x1b[${i + 1};1H${l}${C.off}\x1b[K`; });
  lastFrame = out;
  if (buf) process.stdout.write(buf);
}

// ---------- main ----------
async function main() {
  process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1003h\x1b[?1006h\x1b[2J");
  // q quits for good (exit 0 ends the pane's restart loop); a signal exits non-zero, so the
  // pane restarts pulse, as it does the board.
  const quit = (code = 0) => {
    process.stdout.write("\x1b[?1003l\x1b[?1006l\x1b[?7h\x1b[?25h\x1b[?1049l");
    process.exit(code);
  };
  process.on("SIGTERM", () => quit(143));
  process.on("SIGINT", () => quit(130));
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  let last = { row: null, t: 0 };
  process.stdin.on("data", (d) => {
    const k = d.toString();
    if (k === "q") quit(0);
    if (k === "\x03") quit(130);
    for (const m of k.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)) {
      const [btn, , row, press] = [+m[1], +m[2], +m[3], m[4] === "M"];
      const was = hover?.row;
      hover = { row };
      if (was !== row) render();
      if (btn !== 0 || !press) continue;
      const it = lineMap[row];
      const now = Date.now();
      if (it && last.row === row && now - last.t < 450) {
        if (it.url) execFile("open", [it.url]);
        else if (it.lead) execFile(NODE, [BOARD, "--bring", it.lead]);
        last = { row: null, t: 0 };
      } else last = { row, t: now };
    }
  });
  process.stdout.on("resize", () => {
    cols = process.stdout.columns || 60;
    rows = process.stdout.rows || 20;
    lastFrame = [];
    process.stdout.write("\x1b[2J");
    render();
  });
  await poll();
  askGitHub();
  setInterval(poll, POLL_MS);
  setInterval(askGitHub, GH_MS);
  setInterval(render, 15_000); // the "ago" times and the timeline move on
}

main().catch((e) => { process.stdout.write("\x1b[?25h"); console.error(e); process.exit(1); });
