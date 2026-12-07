#!/usr/bin/env node
// desk.js: the Inbox at the top right of the desk, and the controller that moves panes.
//
//   node tui/desk.js                 run the Inbox (inside the desk session's pane)
//   node tui/desk.js --pin BLOCK     ask the running desk to pin BLOCK on the left
//   node tui/desk.js --home BLOCK    ask the running desk to send BLOCK home
//   node tui/desk.js --return-all    send every parked pane home now (works without the Inbox)
//
// Panes that wait on you are moved onto the desk while the Inbox runs. Nothing moves when the
// desk isn't open. Where each pane came from is kept in <state>/desk.json, so a restart or
// --return-all can always send it back.

import { readFileSync, writeFileSync, mkdirSync, renameSync, appendFileSync, watch, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawn, execFile } from "node:child_process";
import { stateHome } from "./lib/host.js";
import { listAgents } from "./agents.js";
import { listRuns, ROOTS } from "./runs.js";
import { forYouByRun } from "./board-model.js";
import { deskItems, planMoves, ownRecord, ago } from "./desk-model.js";
import * as R from "./desk-rex.js";

const STATE = () => join(stateHome(), "desk.json");
const REQUESTS = () => join(stateHome(), "desk-requests.jsonl");
const PIDFILE = () => join(stateHome(), "desk.pid");
const LOG = () => join(stateHome(), "desk.log");
function log(...a) {
  try { appendFileSync(LOG(), `${new Date().toISOString()} ${a.join(" ")}\n`); } catch {}
}
const RECENT_FOCUS_MS = 90_000; // a pane you moved to in the last 90s doesn't move under you
const POLL_MS = 10_000;
const DESK = process.env.REX_DESK_SESSION || "desk"; // the desk session's name
// Moving a blocked agent onto the desk takes it out of its session, and an orchestrator's
// `rex send -b` only finds blocks in its own session, so a lead can't reach a parked worker.
// Automatic moves stay off unless REX_DESK_AUTOPULL=1; the Inbox rows still show everything.
const AUTOPULL = process.env.REX_DESK_AUTOPULL === "1";
const SCOPE = process.env.REX_DESK_SCOPE ? new RegExp(process.env.REX_DESK_SCOPE) : null; // only these home sessions (tests)

// ---------- state ----------
function load() {
  try { return { desk: {}, pinned: null, dismissed: [], ...JSON.parse(readFileSync(STATE(), "utf8")) }; }
  catch { return { desk: {}, pinned: null, dismissed: [] }; }
}
function save(s) {
  mkdirSync(dirname(STATE()), { recursive: true });
  writeFileSync(`${STATE()}.tmp`, JSON.stringify(s, null, 1));
  renameSync(`${STATE()}.tmp`, STATE());
}
function request(obj) {
  mkdirSync(dirname(REQUESTS()), { recursive: true });
  appendFileSync(REQUESTS(), JSON.stringify(obj) + "\n");
}
function takeRequests() {
  try {
    const lines = readFileSync(REQUESTS(), "utf8").split("\n").filter(Boolean);
    rmSync(REQUESTS());
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
const running = () => {
  try { const pid = Number(readFileSync(PIDFILE(), "utf8")); process.kill(pid, 0); return pid; } catch { return 0; }
};

// ---------- moving ----------
async function deskSessionId() {
  const all = await R.sessions();
  return all.find((s) => s.label === DESK)?.session_id ?? null;
}

async function returnAll() {
  const s = load();
  const desk = await deskSessionId();
  const parked = [...Object.entries(s.desk), ...(s.pinned ? [[s.pinned.block, s.pinned]] : [])];
  for (const [block, e] of parked) {
    if (!e.origin || !desk) continue;
    await R.sendHome(block, e.origin, desk).catch((err) => console.error(`home ${block}: ${err.message}`));
  }
  save({ ...s, desk: {}, pinned: null });
}

// ---------- the Inbox ----------
const C = { // Catppuccin Mocha
  text: "\x1b[38;2;205;214;244m", sub: "\x1b[38;2;166;173;200m", dim: "\x1b[38;2;108;112;134m",
  red: "\x1b[38;2;243;139;168m", peach: "\x1b[38;2;250;179;135m", yellow: "\x1b[38;2;249;226;175m",
  green: "\x1b[38;2;166;227;161m", blue: "\x1b[38;2;137;180;250m", mauve: "\x1b[38;2;203;166;247m",
  sel: "\x1b[48;2;49;50;68m", bold: "\x1b[1m", off: "\x1b[0m",
};
const ICON = { ask: [C.peach, "?"], error: [C.red, "✗"], foryou: [C.yellow, "⚑"], approve: [C.green, "✓"], done: [C.blue, "●"] };
const width = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;
const fit = (s, n) => ([...s].length > n ? [...s].slice(0, Math.max(0, n - 1)).join("") + "…" : s);

function render(ui) {
  const cols = process.stdout.columns || 60;
  const rows = process.stdout.rows || 20;
  const asks = ui.rows.filter((r) => r.kind === "ask" || r.kind === "error").length;
  const fy = ui.rows.filter((r) => r.kind === "foryou").length;
  const ok = ui.rows.filter((r) => r.kind === "approve").length;
  const counts = [asks && `${C.peach}${asks} waiting`, fy && `${C.yellow}⚑ ${fy}`, ok && `${C.green}✓ ${ok}`].filter(Boolean).join(`${C.dim} · `);
  const title = `${C.mauve}${C.bold} DESK${C.off}`;
  const out = [`${title}${" ".repeat(Math.max(1, cols - width(title) - width(counts) - 1))}${counts}${C.off}`];
  out.push(`${C.dim}${"─".repeat(cols)}${C.off}`);
  const room = rows - 4;
  if (!ui.rows.length) out.push(`${C.dim} Nothing needs you.${C.off}`);
  const start = Math.max(0, Math.min(ui.sel - Math.floor(room / 2), ui.rows.length - room));
  ui.rows.slice(start, start + room).forEach((r, i) => {
    const on = start + i === ui.sel;
    const [col, ic] = ICON[r.kind];
    const here = r.block && ui.onDesk.has(r.block) ? `${C.mauve}◧ ` : "";
    const when = r.at ? ago(r.at) : "";
    const head = `${col}${ic}${C.off} ${here}${C.text}${C.bold}${r.who}${C.off}${C.dim} · ${r.where}`;
    const left = cols - width(when) - 2;
    const line = ` ${fit(`${head}`, 999)}`;
    const text = fit(String(r.text).replace(/\s+/g, " "), Math.max(8, cols - width(line) - width(when) - 4));
    const body = `${line}${C.sub}  ${text}`;
    const pad = Math.max(1, cols - width(body) - width(when) - 1);
    out.push(`${on ? C.sel : ""}${width(body) > left ? fit(body, left) : body}${" ".repeat(pad)}${C.dim}${when} ${C.off}`);
  });
  while (out.length < rows - 1) out.push("");
  const note = ui.note ? `${C.yellow}${ui.note}${C.off}  ` : "";
  out.push(`${note}${C.dim}⏎ bring here · h send home · x clear · o open PR · r refresh${C.off}`);
  process.stdout.write("\x1b[H" + out.slice(0, rows).map((l) => l + "\x1b[K" + C.off).join("\n"));
}

// ---------- main loop ----------
async function main() {
  const me = process.env.REX_BLOCK;
  if (!me) { console.error("desk.js runs inside the desk session's Inbox pane (REX_BLOCK is unset)."); process.exit(1); }
  mkdirSync(stateHome(), { recursive: true });
  writeFileSync(PIDFILE(), String(process.pid));

  const ui = { rows: [], sel: 0, onDesk: new Set(), note: "" };
  const touched = {}; // block -> when it became the focused pane of its session
  let lastFocus = null; // session -> focused block, from the previous pass
  let busy = false, again = false;

  async function deskInfo() {
    const desk = await deskSessionId();
    const v = desk ? await R.view(desk) : null;
    const win = (v?.windows ?? []).find((w) => w.layers.some((l) => R.blocksIn(l).includes(me)));
    return { desk, v, win, blocks: win ? win.layers.flatMap((l) => R.blocksIn(l)) : [] };
  }

  // touch=false re-reads focus as the new baseline after our own moves, which shift focus
  // inside the sessions they leave; only focus changes made by you count as touches.
  async function focusPass(touch = true) {
    const now = Date.now();
    const seen = {};
    for (const s of await R.sessions()) {
      const v = await R.view(s.session_id).catch(() => null);
      const w = (v?.windows ?? []).find((x) => x.window_id === v.active_window_id);
      if (w?.focused_block_id) seen[s.session_id] = w.focused_block_id;
    }
    if (lastFocus && touch) for (const [s, b] of Object.entries(seen)) if (lastFocus[s] !== b) touched[b] = now;
    lastFocus = seen;
    return seen;
  }

  async function pass() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const s = load();
      const { desk, v, blocks } = await deskInfo();
      if (!desk) { log("no desk session named", DESK); return; }
      // A failed or partial read must not look like "every pane left": skip the pass instead
      // of forgetting the pin and the parked panes.
      if (!blocks.includes(me)) { log("desk view unavailable, skipping pass"); return; }
      // Forget panes that left the desk some other way (closed, or moved by hand).
      for (const b of Object.keys(s.desk)) if (!blocks.includes(b)) delete s.desk[b];
      if (s.pinned && !blocks.includes(s.pinned.block)) s.pinned = null;

      const requests = takeRequests();
      for (const q of requests) {
        try {
          if (q.returnAll) {
            for (const [b, e] of Object.entries(s.desk)) await R.sendHome(b, e.origin, desk);
            if (s.pinned) await R.sendHome(s.pinned.block, s.pinned.origin, desk);
            s.desk = {}; s.pinned = null;
          }
          if (q.pin && q.pin !== me && q.pin !== s.pinned?.block) {
            // Clear the right column first so the pinned pane takes the desk's full height.
            for (const [b, e] of Object.entries(s.desk)) await R.sendHome(b, e.origin, desk);
            s.desk = {};
            if (s.pinned) await R.sendHome(s.pinned.block, s.pinned.origin, desk);
            s.pinned = null;
            const origin = await R.pullIn(q.pin, { deskSession: desk, anchor: me, direction: "horizontal", side: "before", ratio: 0.58 });
            s.pinned = { block: q.pin, origin };
          }
          if (q.home && s.desk[q.home]) { await R.sendHome(q.home, s.desk[q.home].origin, desk); delete s.desk[q.home]; }
          if (q.home && s.pinned?.block === q.home) { await R.sendHome(q.home, s.pinned.origin, desk); s.pinned = null; }
          if (q.bring) await bring(s, desk, q.bring);
        } catch (e) { ui.note = e.message.slice(0, 60); }
      }

      await focusPass(!requests.length);
      const now = Date.now();
      const deskFocus = (v?.windows ?? []).find((w) => w.window_id === v.active_window_id)?.focused_block_id;
      const focused = new Set(Object.entries(touched).filter(([, t]) => now - t < RECENT_FOCUS_MS).map(([b]) => b));
      if (deskFocus && deskFocus !== me) focused.add(deskFocus); // the pane you're answering on the desk

      const agents = (await listAgents()).filter((a) => !SCOPE || SCOPE.test(a.home));
      const asking = agents
        .filter((a) => ownRecord(a.records)?.state === "blocked")
        .sort((a, b) => Date.parse(ownRecord(a.records).updated_at) - Date.parse(ownRecord(b.records).updated_at))
        .map((a) => a.address);
      const mine = Object.fromEntries(Object.entries(s.desk).map(([b, e]) => [b, { leftAt: e.leftAt, manual: e.manual }]));
      const plan = planMoves({ desk: mine, asking: AUTOPULL ? asking : [], focused, pinned: s.pinned?.block ?? null, now });
      if (plan.pull.length || plan.send.length) log("pull", plan.pull.join(",") || "-", "send", plan.send.join(",") || "-");
      else if (asking.length) log("asking", asking.length, "focused", [...focused].join(","), "on desk", Object.keys(mine).length);

      for (const b of plan.send) {
        try { await R.sendHome(b, s.desk[b].origin, desk); delete s.desk[b]; } catch (e) { ui.note = e.message.slice(0, 60); }
      }
      for (const [b, e] of Object.entries(plan.desk)) if (s.desk[b]) s.desk[b] = { ...s.desk[b], leftAt: e.leftAt };
      for (const b of plan.pull) {
        try { await bring(s, desk, b, false); } catch (e) { ui.note = e.message.slice(0, 60); }
      }
      save(s);
      if (plan.pull.length || plan.send.length) await focusPass(false);

      const runs = await listRuns();
      ui.onDesk = new Set(Object.keys(s.desk));
      const prevKey = ui.rows[ui.sel]?.key;
      ui.rows = deskItems({ agents, forYou: forYouByRun(runs), dismissed: new Set(s.dismissed) });
      const i = ui.rows.findIndex((r) => r.key === prevKey);
      ui.sel = i >= 0 ? i : Math.min(ui.sel, Math.max(0, ui.rows.length - 1));
    } catch (e) {
      ui.note = String(e.message ?? e).slice(0, 60);
      log("pass failed:", e.stack ?? e);
    } finally {
      busy = false;
      render(ui);
      if (again) { again = false; setTimeout(pass, 200); }
    }
  }

  // Put a pane on the desk below the Inbox (or below the last parked pane).
  async function bring(s, desk, block, manual = true) {
    if (block === me || block === s.pinned?.block) return;
    if (s.desk[block]) { if (manual) await R.api("session.focus_block", { block_id: block }, desk); return; }
    const last = Object.keys(s.desk).at(-1);
    // A moved pane brings its focus along (a one-pane window always has its pane focused).
    // An automatic pull must not take your cursor, so focus goes back where it was.
    const dv = await R.view(desk);
    const before = (dv?.windows ?? []).find((w) => w.window_id === dv.active_window_id)?.focused_block_id;
    const origin = await R.pullIn(block, last
      ? { deskSession: desk, anchor: last, direction: "vertical", side: "after", ratio: 0.5 }
      : { deskSession: desk, anchor: me, direction: "vertical", side: "after", ratio: 0.3 });
    s.desk[block] = { origin, ...(manual ? { manual: true } : {}) };
    if (manual) await R.api("session.focus_block", { block_id: block }, desk);
    else if (before) await R.api("session.focus_block", { block_id: before }, desk);
  }

  // Keys
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  const restore = () => process.stdout.write("\x1b[?25h\x1b[?1049l");
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on("data", async (d) => {
    const k = d.toString();
    const row = ui.rows[ui.sel];
    if (k === "\x03" || k === "q") { restore(); rmSync(PIDFILE(), { force: true }); process.exit(0); }
    if (k === "j" || k === "\x1b[B") ui.sel = Math.min(ui.sel + 1, ui.rows.length - 1);
    else if (k === "k" || k === "\x1b[A") ui.sel = Math.max(ui.sel - 1, 0);
    else if (k === "r") pass();
    else if (row && (k === "\r" || k === "p")) {
      if (row.block) { request({ bring: row.block }); pass(); }
      else if (row.url) execFile("open", [row.url]);
    } else if (row && k === "o" && (row.url || row.pr)) execFile("open", [row.url ?? `https://github.com/search?q=${row.pr}&type=pullrequests`]);
    else if (row && k === "h" && row.block) { request({ home: row.block }); pass(); }
    else if (row && k === "x") {
      const s = load();
      s.dismissed = [...new Set([...(s.dismissed ?? []), row.key])].slice(-500);
      if (row.block && s.desk[row.block]) request({ home: row.block });
      save(s); pass();
    }
    render(ui);
  });
  process.stdout.on("resize", () => render(ui));

  // Wake on status changes, run-folder changes and requests; poll as a backstop.
  let debounce;
  const soon = () => { clearTimeout(debounce); debounce = setTimeout(pass, 400); };
  const startEvents = () => {
    const ev = spawn("rex", ["events", "--all", "--json"], { stdio: ["ignore", "pipe", "ignore"] });
    ev.stdout.on("data", (b) => { if (/program_status|window_closed|block_closed/.test(String(b))) soon(); });
    ev.on("exit", () => setTimeout(startEvents, 2000));
  };
  startEvents();
  for (const root of ROOTS()) { try { watch(root, { recursive: true }, soon); } catch {} }
  watch(stateHome(), (_, f) => { if (f === "desk-requests.jsonl") soon(); });
  setInterval(pass, POLL_MS);
  setInterval(() => render(ui), 30_000); // keep "2m" ages fresh
  await pass();
}

// ---------- CLI ----------
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
if (argv.includes("--return-all")) {
  if (running()) request({ returnAll: true });
  else await returnAll();
} else if (flag("--pin")) request({ pin: flag("--pin") });
else if (flag("--home")) request({ home: flag("--home") });
else if (flag("--bring")) request({ bring: flag("--bring") });
else await main();
