#!/usr/bin/env node
// yard.js: the workstation's Pokémon yard, under the board. One lane per orchestrator, stacked
// top to bottom, with the lead and its workers walking in it. They walk while working, stand
// with "!" when they need you, and doze when idle a while. No names on screen: hover over a
// Pokémon for who it is, its level and how far it is from evolving. Merged units pay XP (the
// box, lib/box.js), and a Pokémon that reaches its evolution level flashes into its new form.
// Double-click a lane to bring that lead into the slot column, as on the board.
//
// Usage: node tui/yard.js   (the workstation opens it; q quits)

import { execFile } from "node:child_process";
import { listAgents } from "./agents.js";
import { listRuns } from "./runs.js";
import { forYouByRun } from "./board-model.js";
import { findLeads, boardRows } from "./workstation-model.js";
import { yardLanes, laneAt, lanesThatFit, rescale } from "./yard-model.js";
import { queryKitty, kittyPlace, kittyUnplace, kittyFreeAll } from "./kitty.js";
import { assign, nextEvolution, animsOf, animKey, imageCache, newWalker, step, clamp, hash } from "./lib/mon.js";
import { loadBox, saveBox, settle } from "./lib/box.js";
import { loadRuns, mapAgents } from "./lib/workflow.js";
import { nameOf } from "./lib/names.js";

const NODE = process.execPath;
const BOARD = new URL("./workstation.js", import.meta.url).pathname;
const TOP = 1;
const LANE = 4; // rows per lane: one for the tooltip and "!", three of sprites
const SPRITE = { cols: 6, rows: 3 }; // a sprite's size in cells
const MIN_COLS = 20; // narrower (the board collapsed): draw nothing
const POLL_MS = 3000, XP_MS = 60_000, TICK_MS = 100, SLEEP_AFTER = 3 * 60_000, EVOLVE_MS = 4000;
const C = {
  text: "\x1b[38;2;205;214;244m", dim: "\x1b[38;2;108;112;134m", peach: "\x1b[38;2;250;179;135m",
  green: "\x1b[38;2;166;227;161m", yellow: "\x1b[38;2;249;226;175m",
  bold: "\x1b[1m", off: "\x1b[0m",
};

let cols = process.stdout.columns || 40, rows = process.stdout.rows || 20;
let lanes = [];
let picks = {}; // address -> { line, level, dex, xp }, from the box at the last poll
let who = {}; // address -> { role, label, session } from orchestrate's state, for the tooltip
let kitty = false;
const mons = {}; // address -> walker + { frame, frameAt, lastActive, dex, prev, evolveUntil }
const shown = {}; // address -> { img, pid, x, row }: its placement on screen now
let nextPid = 1;
const images = imageCache(2000);
let redraw = true;
let hover = null; // { row, col } of the mouse

function freeAll() {
  if (kitty) process.stdout.write(kittyFreeAll());
  images.reset();
  for (const k of Object.keys(shown)) delete shown[k];
}

// Who walks in a lane: the lead first, then its workers, as many as fit across the pane.
function members(lane) {
  const room = Math.max(1, Math.floor((cols - 2) / 4));
  return [{ address: lane.block, mood: lane.mood, lead: true }, ...lane.workers].slice(0, room);
}
const everyone = () => lanes.slice(0, lanesThatFit(rows, TOP, LANE)).flatMap((l, i) => members(l).map((m) => ({ ...m, lane: i, run: l.short })));
const entries = () => everyone().map((m) => ({ address: m.address, session: who[m.address]?.session }));

async function poll() {
  try {
    const [runs, agents] = await Promise.all([listRuns(), listAgents()]);
    lanes = yardLanes(boardRows(findLeads(runs, agents), forYouByRun(runs)), agents);
    picks = assign(entries());
  } catch { /* keep the last lanes */ }
}

// XP: pay merged units and reviews into the box, as the Herdr plugin did. loadRuns asks GitHub
// about ready PRs, so this runs once a minute, not every poll.
async function payXp() {
  try {
    const agents = await listAgents();
    const runs = await loadRuns(agents.map((a) => a.cwd).filter(Boolean));
    const placed = mapAgents(agents, (a) => a.cwd, runs);
    who = Object.fromEntries(Object.entries(placed).map(([a, p]) => [a, { role: p.role, label: p.label, session: p.session }]));
    const box = loadBox();
    const seen = Object.entries(placed).filter(([a]) => picks[a])
      .map(([a, p]) => ({ session: p.session, line: picks[a].line, role: p.role, run: p.run }));
    if (settle(box, seen, runs)) saveBox(box);
    picks = assign(entries(), box);
  } catch { /* try again next minute */ }
}

// The tooltip for a Pokémon: its form, level, run and role, what it's doing, and evolution.
function tooltip(m, w) {
  const p = m && picks[m.address];
  if (!p) return "";
  const at = nextEvolution(p.line, p.level, hash(m.address));
  const role = m.lead ? "lead" : who[m.address]?.label ?? "worker";
  const mood = m.mood === "blocked" ? `${C.peach}needs you` : m.mood === "working" ? `${C.green}working` : `${C.dim}${m.mood}`;
  const evo = w?.evolveUntil > Date.now() ? `${C.yellow}${C.bold}evolved!` : at ? `${C.dim}${at - p.level} lv to evolve` : `${C.dim}fully evolved`;
  return `${C.text}${C.bold}${nameOf(p.dex)}${C.off} ${C.dim}Lv${p.level} · ${m.run} ${role} · ${mood}${C.off}${C.dim} · ${evo}${C.off}`;
}

function frame() {
  const now = Date.now();
  let out = "";
  if (redraw) { freeAll(); out += "\x1b[2J"; redraw = false; }
  if (cols < MIN_COLS) {
    if (Object.keys(shown).length) freeAll();
    if (out) process.stdout.write(out);
    return;
  }
  const all = everyone();
  const hi = Math.max(1, cols - SPRITE.cols);
  const nLanes = all.length ? Math.max(...all.map((m) => m.lane + 1)) : 0;
  const hovered = hover && all.find((m) => {
    const w = mons[m.address];
    const top = TOP + m.lane * LANE + 1;
    return w && hover.row >= top && hover.row < top + SPRITE.rows && hover.col >= w.x && hover.col < w.x + SPRITE.cols;
  });
  const hoverLane = hover ? laneAt(hover.row, nLanes, TOP, LANE) : -1;

  // Text: each lane's top row holds the tooltip and the "!" marks; sprites sit on the rows below.
  const marks = {};
  for (const m of all) if (m.mood === "blocked" && mons[m.address]) (marks[m.lane] ??= []).push(mons[m.address].x);
  for (let i = 0; i < nLanes; i++) {
    const row = TOP + i * LANE;
    const evolving = all.find((m) => m.lane === i && mons[m.address]?.evolveUntil > now);
    const tip = hovered?.lane === i ? tooltip(hovered, mons[hovered.address])
      : hoverLane === i ? tooltip(all.find((m) => m.lane === i && m.lead), null)
      : evolving ? tooltip(evolving, mons[evolving.address]) : "";
    out += `\x1b[${row};1H\x1b[2K${tip ? ` ${tip}` : ""}`;
    if (!tip) for (const x of marks[i] ?? []) out += `\x1b[${row};${x + 2}H${C.peach}${C.bold}!${C.off}`;
  }
  for (let r = TOP + nLanes * LANE; r <= rows; r++) out += `\x1b[${r};1H\x1b[2K`;

  const live = new Set();
  for (const m of all) {
    live.add(m.address);
    const p = picks[m.address];
    if (!p) continue;
    let w = mons[m.address];
    if (!w) w = mons[m.address] = { ...newWalker(clamp(Math.round(Math.random() * hi), 1, hi), now), frame: 0, frameAt: 0, lastActive: now, dex: p.dex };
    if (w.dex !== p.dex) { w.prev = w.dex; w.dex = p.dex; w.evolveUntil = now + EVOLVE_MS; }
    if (m.mood === "working") w.lastActive = now;
    const mood = m.mood === "idle" && now - w.lastActive > SLEEP_AFTER ? "sleep" : m.mood;
    const evolving = w.evolveUntil > now;
    step(w, evolving ? "blocked" : mood, 1, hi, now); // it stands still while it evolves
    const row = TOP + m.lane * LANE + 1;
    if (!kitty) { out += `\x1b[${row + 1};${w.x}H${mood === "blocked" ? C.peach : mood === "working" ? C.green : C.dim}${w.dir === "r" ? "o>" : "<o"}${C.off}`; continue; }
    // While evolving, it flickers between the old form and the new one.
    const dex = evolving && w.prev && Math.floor(now / 250) % 2 ? w.prev : w.dex;
    const a = animsOf(dex);
    const anim = a[animKey(evolving ? "blocked" : mood, w.dir)] ?? a.idleR ?? a.walkR;
    if (!anim) continue;
    // Step the animation by the GIF's own frame times, not every tick.
    if (now >= w.frameAt) { w.frame = (w.frame + 1) % anim.frames.length; w.frameAt = now + (anim.delays[w.frame] ?? 125); }
    const [img, send] = images.id(anim.frames[w.frame % anim.frames.length]);
    const was = shown[m.address];
    if (was && was.img === img && was.x === w.x && was.row === row) continue; // nothing changed
    out += send;
    if (was) out += kittyUnplace(was.img, was.pid);
    const pid = was?.pid ?? nextPid++;
    out += kittyPlace(img, pid, row, w.x, SPRITE);
    shown[m.address] = { img, pid, x: w.x, row };
  }
  for (const [addr, s] of Object.entries(shown)) if (!live.has(addr)) { out += kittyUnplace(s.img, s.pid); delete shown[addr]; }
  for (const addr of Object.keys(mons)) if (!live.has(addr)) delete mons[addr];
  process.stdout.write(out);
}

async function main() {
  if (process.stdout.isTTY) kitty = await queryKitty().catch(() => false);
  // Mouse: clicks and motion (1003) in SGR form, so hovering shows the tooltip.
  process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1003h\x1b[?1006h");
  // q quits for good (exit 0 ends the pane's restart loop); a signal exits non-zero, so the
  // pane restarts the yard, as it does the board.
  const quit = (code = 0) => {
    freeAll();
    process.stdout.write("\x1b[?1003l\x1b[?1006l\x1b[?7h\x1b[?25h\x1b[?1049l");
    process.exit(code);
  };
  process.on("SIGTERM", () => quit(143));
  process.on("SIGINT", () => quit(130));
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  let last = { lane: -1, t: 0 };
  process.stdin.on("data", (d) => {
    const k = d.toString();
    if (k === "q") quit(0);
    if (k === "\x03") quit(130);
    for (const m of k.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)) {
      const [btn, col, row, press] = [+m[1], +m[2], +m[3], m[4] === "M"];
      hover = { row, col };
      if (btn !== 0 || !press) continue; // motion (35) or a release only moves the hover
      const i = laneAt(row, lanes.length, TOP, LANE);
      if (i < 0) continue;
      const now = Date.now();
      if (last.lane === i && now - last.t < 450) {
        execFile(NODE, [BOARD, "--bring", lanes[i].block]);
        last = { lane: -1, t: 0 };
      } else last = { lane: i, t: now };
    }
  });
  process.stdout.on("resize", () => {
    const was = cols;
    cols = process.stdout.columns || 40;
    rows = process.stdout.rows || 20;
    for (const w of Object.values(mons)) for (const k of ["x", "from", "target"]) w[k] = rescale(w[k], was, cols);
    redraw = true;
  });
  await poll();
  payXp();
  setInterval(poll, POLL_MS);
  setInterval(payXp, XP_MS);
  setInterval(frame, TICK_MS);
}

main().catch((e) => { process.stdout.write("\x1b[?25h"); console.error(e); process.exit(1); });
