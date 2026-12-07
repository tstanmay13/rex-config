#!/usr/bin/env node
// yard.js: the workstation's Pokémon yard, under the board. An open meadow, not rows: each
// orchestrator has a camp somewhere in the field and wanders around it, and its workers and
// verifiers roam loosely around their lead, so each run reads as a little herd.
//
//   working  walks briskly          idle  ambles, then dozes off (z) after a few minutes
//   needs you  hops in place with a "!" over its head
//   evolving  stands still, flickers between forms, sparkles
//
// Lower Pokémon draw in front of higher ones. No names on screen: hover over a Pokémon for
// its form, level, run, role, what it's doing and how far it is from evolving. Double-click
// one to bring its lead into the slot column. Merged units and reviews pay XP into the box
// (lib/box.js) once a minute; Lv 16 and 32 evolve.
//
// Usage: node tui/yard.js   (the workstation opens it; q quits)

import { execFile } from "node:child_process";
import { listAgents } from "./agents.js";
import { listRuns } from "./runs.js";
import { forYouByRun } from "./board-model.js";
import { findLeads, boardRows } from "./workstation-model.js";
import { yardHerds, camp as campIn, hitAt, rescale } from "./yard-model.js";
import { queryKitty, kittyPlace, kittyUnplace, kittyFreeAll } from "./kitty.js";
import { assign, nextEvolution, animsOf, animKey, imageCache, clamp, hash } from "./lib/mon.js";
import { loadBox, saveBox, settle } from "./lib/box.js";
import { loadRuns, mapAgents } from "./lib/workflow.js";
import { nameOf } from "./lib/names.js";

const NODE = process.execPath;
const BOARD = new URL("./workstation.js", import.meta.url).pathname;
const SPRITE = { cols: 6, rows: 3 }; // a sprite's size in cells
const MIN_COLS = 20; // narrower (the board collapsed): draw nothing
const POLL_MS = 3000, XP_MS = 60_000, TICK_MS = 80, SLEEP_AFTER = 3 * 60_000, EVOLVE_MS = 4000;
const SPEED = { working: 7, idle: 2.2 }; // columns per second; rows move at half that
const C = {
  text: "\x1b[38;2;205;214;244m", dim: "\x1b[38;2;108;112;134m", peach: "\x1b[38;2;250;179;135m",
  green: "\x1b[38;2;166;227;161m", yellow: "\x1b[38;2;249;226;175m", grass: "\x1b[38;2;64;99;72m",
  grass2: "\x1b[38;2;88;130;92m", pink: "\x1b[38;2;245;194;231m", sky: "\x1b[38;2;137;180;250m",
  bold: "\x1b[1m", off: "\x1b[0m",
};

let cols = process.stdout.columns || 40, rows = process.stdout.rows || 20;
let herds = []; // yardHerds(): one per orchestrator, with its workers
let picks = {}; // address -> { line, level, dex, xp }, from the box
let who = {}; // address -> { role, label, session } from orchestrate's state
let kitty = false;
const mons = {}; // address -> { x, y, tx, ty, fx, fy, start, dur, moving, pauseUntil, dir, frame, frameAt, lastActive, dex, prev, evolveUntil }
const shown = {}; // address -> { img, pid, x, y }
let nextPid = 1;
const images = imageCache(2000);
let redraw = true, lastText = "", lastCells = []; // lastCells: [row, col, width] of text drawn last frame
let hover = null; // { row, col }

const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const vis = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;

function freeAll() {
  if (kitty) process.stdout.write(kittyFreeAll());
  images.reset();
  for (const k of Object.keys(shown)) delete shown[k];
}

// ---------- the field ----------
// Where sprites may stand: their top-left cell stays inside the pane.
const field = () => ({ x0: 1, x1: Math.max(1, cols - SPRITE.cols), y0: 2, y1: Math.max(2, rows - SPRITE.rows) });

const camp = (i, n) => campIn(i, n, field());

// Grass, a few flowers and pebbles: fixed for a pane size, so the meadow doesn't flicker.
let meadow = { key: "", items: [] };
function scenery() {
  const key = `${cols}x${rows}`;
  if (meadow.key === key) return meadow.items;
  const items = [];
  const tufts = [["ᵛ", C.grass], ["ʷ", C.grass], ["·", C.grass2], ["ˬ", C.grass], ["⸒", C.grass2], ["‚", C.grass]];
  for (let y = 2; y <= rows; y++) {
    for (let x = 1; x < cols; x++) {
      const h = hash(`${x},${y}`) % 1000;
      if (h < 38) items.push({ y, x, s: `${tufts[h % tufts.length][1]}${tufts[h % tufts.length][0]}` });
      else if (h < 41) items.push({ y, x, s: `${h % 2 ? C.pink : C.yellow}${h % 3 ? "✿" : "❀"}` });
      else if (h < 43) items.push({ y, x, s: `${C.dim}∘` });
    }
  }
  return (meadow = { key, items }).items;
}

// ---------- who is in the field ----------
function everyone() {
  const out = [];
  herds.forEach((h, i) => {
    out.push({ address: h.block, mood: h.mood, lead: true, herd: i, run: h.short, leadBlock: h.block });
    for (const w of h.workers) out.push({ ...w, herd: i, run: h.short, leadBlock: h.block });
  });
  return out;
}
const entries = () => everyone().map((m) => ({ address: m.address, session: who[m.address]?.session }));

async function poll() {
  try {
    const [runs, agents] = await Promise.all([listRuns(), listAgents()]);
    herds = yardHerds(boardRows(findLeads(runs, agents), forYouByRun(runs)), agents);
    picks = assign(entries());
  } catch { /* keep the last herds */ }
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

// ---------- movement ----------
// A lead roams its camp; a worker roams near wherever its lead is now.
function pickTarget(m, w, now) {
  const f = field();
  const n = herds.length || 1;
  let cx, cy, rx, ry;
  if (m.lead) ({ cx, cy, rx, ry } = camp(m.herd, n));
  else {
    const lead = mons[m.leadBlock];
    ({ cx, cy } = lead ? { cx: lead.x, cy: lead.y } : camp(m.herd, n));
    rx = Math.min(12, cols / 3); ry = 3;
  }
  return { tx: Math.round(clamp(cx + rand(-rx, rx), f.x0, f.x1)), ty: Math.round(clamp(cy + rand(-ry, ry), f.y0, f.y1)) };
}

function move(m, w, mood, now) {
  const walks = mood === "working" || mood === "idle";
  if (w.moving) {
    const t = clamp((now - w.start) / w.dur, 0, 1);
    // Ease in and out, so they set off and arrive gently.
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    w.x = Math.round(w.fx + (w.tx - w.fx) * e);
    w.y = Math.round(w.fy + (w.ty - w.fy) * e);
    if (t >= 1 || !walks) {
      w.moving = false;
      w.pauseUntil = now + (mood === "working" ? rand(400, 2200) : rand(3000, 11000));
    }
  } else if (walks && now >= w.pauseUntil) {
    const { tx, ty } = pickTarget(m, w, now);
    const dist = Math.hypot(tx - w.x, (ty - w.y) * 2);
    if (dist >= 3) {
      Object.assign(w, { fx: w.x, fy: w.y, tx, ty, start: now, moving: true, dur: (dist / (SPEED[mood] ?? SPEED.idle)) * 1000 });
      if (tx !== w.x) w.dir = tx > w.x ? "r" : "l";
    } else w.pauseUntil = now + rand(800, 2500);
  }
  const f = field();
  w.x = clamp(w.x, f.x0, f.x1);
  w.y = clamp(w.y, f.y0, f.y1);
}

const spriteAt = (row, col) => hitAt(Object.entries(mons).map(([key, w]) => ({ key, x: w.x, y: w.y })), row, col, SPRITE);

// ---------- tooltip ----------
function tooltip(m, w) {
  const p = picks[m.address];
  if (!p) return "";
  const at = nextEvolution(p.line, p.level, hash(m.address));
  const role = m.lead ? "lead" : who[m.address]?.label ?? "worker";
  const mood = m.mood === "blocked" ? `${C.peach}needs you` : m.mood === "working" ? `${C.green}working` : `${C.dim}${m.mood}`;
  const evo = w?.evolveUntil > Date.now() ? `${C.yellow}${C.bold}✦ evolved!` : at ? `${C.dim}${at - p.level} lv to evolve` : `${C.dim}fully evolved`;
  return `${C.text}${C.bold}${nameOf(p.dex)}${C.off}${C.dim} Lv${p.level} · ${m.run} ${role} · ${mood}${C.dim} · ${evo}${C.off}`;
}

// ---------- drawing ----------
function frame() {
  const now = Date.now();
  let out = "";
  if (redraw) { freeAll(); out += "\x1b[2J"; lastText = ""; lastCells = []; redraw = false; }
  if (cols < MIN_COLS) {
    if (Object.keys(shown).length) freeAll();
    if (lastText) { out += "\x1b[2J"; lastText = ""; lastCells = []; }
    if (out) process.stdout.write(out);
    return;
  }
  const all = everyone();
  const f = field();

  // Move everyone first, so text and sprites agree on where they are.
  const live = new Set();
  for (const m of all) {
    live.add(m.address);
    const p = picks[m.address];
    if (!p) continue;
    let w = mons[m.address];
    if (!w) {
      const c = camp(m.herd, herds.length || 1);
      const x = Math.round(clamp(c.cx + rand(-c.rx, c.rx), f.x0, f.x1)), y = Math.round(clamp(c.cy + rand(-c.ry, c.ry), f.y0, f.y1));
      w = mons[m.address] = { x, y, fx: x, fy: y, tx: x, ty: y, moving: false, pauseUntil: now + rand(200, 2500), dir: Math.random() < 0.5 ? "l" : "r", frame: 0, frameAt: 0, lastActive: now, dex: p.dex };
    }
    if (w.dex !== p.dex) { w.prev = w.dex; w.dex = p.dex; w.evolveUntil = now + EVOLVE_MS; }
    if (m.mood === "working") w.lastActive = now;
    w.mood = m.mood === "idle" && now - w.lastActive > SLEEP_AFTER ? "sleep" : m.mood;
    move(m, w, w.evolveUntil > now ? "evolving" : w.mood, now);
  }
  for (const addr of Object.keys(mons)) if (!live.has(addr)) delete mons[addr];

  // Which Pokémon the mouse is over: the frontmost (lowest) one.
  const hovered = hover && all.find((m) => m.address === spriteAt(hover.row, hover.col));

  // Text layer: meadow, then marks over heads, then the tooltip. Written only when it changes.
  const items = [...scenery()];
  for (const m of all) {
    const w = mons[m.address];
    if (!w) continue;
    const hop = w.mood === "blocked" && Math.floor(now / 600) % 2 ? -1 : 0;
    w.hop = hop;
    if (w.evolveUntil > now) {
      const s = Math.floor(now / 200) % 2 ? "✦" : "✧";
      items.push({ y: w.y - 1, x: w.x + 1, s: `${C.yellow}${s}` }, { y: w.y + 1, x: w.x - 1, s: `${C.sky}${s}` }, { y: w.y + 2, x: w.x + SPRITE.cols, s: `${C.pink}${s}` });
    } else if (w.mood === "blocked") items.push({ y: w.y - 1 + hop, x: w.x + 2, s: `${C.peach}${C.bold}!` });
    else if (w.mood === "sleep" && Math.floor(now / 900) % 3) items.push({ y: w.y - 1, x: w.x + SPRITE.cols - 1 + (Math.floor(now / 900) % 3), s: `${C.dim}ᶻ` });
  }
  const tipFor = hovered ?? all.find((m) => mons[m.address]?.evolveUntil > now);
  if (tipFor) {
    const w = mons[tipFor.address];
    const tip = ` ${tooltip(tipFor, w)} `;
    const len = vis(tip);
    const y = w.y - 2 >= 1 ? w.y - 2 : w.y + SPRITE.rows;
    const x = clamp(w.x + 3 - Math.floor(len / 2), 1, Math.max(1, cols - len));
    items.push({ y, x, s: `\x1b[48;2;30;30;46m${tip}\x1b[49m`, tip: true });
  }
  let text = "";
  const cells = [];
  for (const it of items) {
    if (it.y < 1 || it.y > rows || it.x < 1 || (!it.tip && it.x >= cols)) continue;
    text += `\x1b[${it.y};${it.x}H${it.s}${C.off}`;
    cells.push([it.y, it.x, vis(it.s)]);
  }
  if (text !== lastText) {
    // Blank only what was drawn last frame, then draw this frame's text.
    for (const [y, x, n] of lastCells) out += `\x1b[${y};${x}H${" ".repeat(n)}`;
    out += text;
    lastText = text;
    lastCells = cells;
  }

  // Sprites: placed only when their frame or cell changes; lower ones in front.
  for (const m of all) {
    const w = mons[m.address];
    if (!w) continue;
    const evolving = w.evolveUntil > now;
    const y = w.y + (w.hop ?? 0);
    if (!kitty) {
      const col = w.mood === "blocked" ? C.peach : w.mood === "working" ? C.green : C.dim;
      out += `\x1b[${y + 1};${w.x + 2}H${col}${w.dir === "r" ? "o>" : "<o"}${C.off}`;
      continue;
    }
    // While evolving it flickers between the old form and the new one.
    const dex = evolving && w.prev && Math.floor(now / 250) % 2 ? w.prev : w.dex;
    const a = animsOf(dex);
    const anim = a[animKey(evolving ? "blocked" : w.mood, w.dir)] ?? a.idleR ?? a.walkR;
    if (!anim) continue;
    if (now >= w.frameAt) { w.frame = (w.frame + 1) % anim.frames.length; w.frameAt = now + (anim.delays[w.frame] ?? 125); }
    const [img, send] = images.id(anim.frames[w.frame % anim.frames.length]);
    const was = shown[m.address];
    if (was && was.img === img && was.x === w.x && was.y === y) continue;
    out += send;
    if (was) out += kittyUnplace(was.img, was.pid);
    const pid = was?.pid ?? nextPid++;
    out += kittyPlace(img, pid, y, w.x, SPRITE, 10 + y * 4 + (m.lead ? 1 : 0));
    shown[m.address] = { img, pid, x: w.x, y };
  }
  for (const [addr, s] of Object.entries(shown)) if (!live.has(addr)) { out += kittyUnplace(s.img, s.pid); delete shown[addr]; }
  if (out) process.stdout.write(out);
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
  let last = { addr: null, t: 0 };
  process.stdin.on("data", (d) => {
    const k = d.toString();
    if (k === "q") quit(0);
    if (k === "\x03") quit(130);
    for (const m of k.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)) {
      const [btn, col, row, press] = [+m[1], +m[2], +m[3], m[4] === "M"];
      hover = { row, col };
      if (btn !== 0 || !press) continue; // motion (35) and releases only move the hover
      const addr = spriteAt(row, col);
      const hit = addr && everyone().find((x) => x.address === addr);
      if (!hit) continue;
      const now = Date.now();
      if (last.addr === hit.address && now - last.t < 450) {
        execFile(NODE, [BOARD, "--bring", hit.leadBlock]);
        last = { addr: null, t: 0 };
      } else last = { addr: hit.address, t: now };
    }
  });
  process.stdout.on("resize", () => {
    const wasC = cols, wasR = rows;
    cols = process.stdout.columns || 40;
    rows = process.stdout.rows || 20;
    for (const w of Object.values(mons)) {
      for (const k of ["x", "fx", "tx"]) w[k] = rescale(w[k], wasC, cols);
      for (const k of ["y", "fy", "ty"]) w[k] = rescale(w[k], wasR, rows);
    }
    redraw = true;
  });
  await poll();
  payXp();
  setInterval(poll, POLL_MS);
  setInterval(payXp, XP_MS);
  setInterval(frame, TICK_MS);
}

main().catch((e) => { process.stdout.write("\x1b[?25h"); console.error(e); process.exit(1); });
