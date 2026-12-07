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
import { loadPunted } from "./lib/punted.js";
import { listAgents } from "./agents.js";
import { listRuns } from "./runs.js";
import { forYouByRun } from "./board-model.js";
import { findLeads, boardRows } from "./workstation-model.js";
import { yardHerds, camp as campIn, hitAt, spriteCells, rescale } from "./yard-model.js";
import { queryKitty, kittyPlace, kittyUnplace, kittyFreeAll } from "./kitty.js";
import { assign, nextEvolution, croppedAnimsOf, forget, animKey, imageCache, clamp, hash } from "./lib/mon.js";
import { loadSprite } from "./lib/sprites.js";
import { loadBox, saveBox, settle } from "./lib/box.js";
import { loadRuns, mapAgents } from "./lib/workflow.js";
import { nameOf } from "./lib/names.js";

const NODE = process.execPath;
const BOARD = new URL("./workstation.js", import.meta.url).pathname;
const PX_PER_ROW = 14; // sprite pixels per terminal row: lower makes Pokémon bigger
const MAX_ROWS = 9; // the tallest a sprite gets (spriteCells caps it)
const MIN_COLS = 20; // narrower (the board collapsed): draw nothing
const POLL_MS = 3000, XP_MS = 60_000, TICK_MS = 33, SLEEP_AFTER = 3 * 60_000, EVOLVE_MS = 4000;
const SPEED = { working: 7, idle: 2.2 }; // columns per second; rows move at half that
const C = {
  text: "\x1b[38;2;205;214;244m", dim: "\x1b[38;2;108;112;134m", peach: "\x1b[38;2;250;179;135m",
  green: "\x1b[38;2;166;227;161m", yellow: "\x1b[38;2;249;226;175m", grass: "\x1b[38;2;64;99;72m",
  grass2: "\x1b[38;2;88;130;92m", night: "\x1b[38;2;44;66;58m", firefly: "\x1b[38;2;240;230;140m", pink: "\x1b[38;2;245;194;231m", sky: "\x1b[38;2;137;180;250m",
  bold: "\x1b[1m", off: "\x1b[0m",
};

let cols = process.stdout.columns || 40, rows = process.stdout.rows || 20;
let herds = []; // yardHerds(): one per orchestrator, with its workers
let picks = {}; // address -> { line, level, dex, xp }, from the box
let who = {}; // address -> { role, label, session } from orchestrate's state
let kitty = false;
// x, y: where its feet are, in fractional cells (x the middle column, y the bottom row).
// rect: the cells its sprite covers this frame, for hover and marks.
const mons = {}; // address -> { x, y, tx, ty, fx, fy, start, dur, moving, pauseUntil, dir, frame, frameAt, lastActive, dex, prev, evolveUntil, rect }
const shown = {}; // address -> { img, pid, at } (at: the placement's position, as text)
let nextPid = 1;
const images = imageCache(2000);
let redraw = true;
let lastCells = new Map(); // "row,col" -> { s, n }: the text drawn last frame
let lastTip = null; // { y, x, n }: the hover label drawn last frame
const effects = []; // floating text: { x, y, s, born, life }
let nextMeet = 0;
let hover = null; // { row, col }
let cell = { w: 9, h: 19 }; // a cell's size in pixels; the terminal tells us (CSI 16 t)
const fetching = new Set(); // dex numbers whose sprites are downloading

const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const vis = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;

function freeAll() {
  if (kitty) process.stdout.write(kittyFreeAll());
  images.reset();
  for (const k of Object.keys(shown)) delete shown[k];
}

// ---------- the field ----------
// Where feet may stand: far enough from the edges that a big sprite stays inside the pane.
const field = () => ({ x0: 6, x1: Math.max(6, cols - 5), y0: clamp(MAX_ROWS, 2, rows), y1: Math.max(2, rows) });

const camp = (i, n) => campIn(i, n, field());

// Grass, a few flowers and pebbles: fixed for a pane size, so the meadow doesn't flicker.
let meadow = { key: "", items: [] };
const isNight = () => { const h = new Date().getHours(); return h < 7 || h >= 19; };
function scenery() {
  const night = isNight();
  const key = `${cols}x${rows}${night ? "n" : "d"}`;
  if (meadow.key === key) return meadow.items;
  const items = [];
  const g1 = night ? C.night : C.grass, g2 = night ? C.grass : C.grass2;
  const tufts = [["ᵛ", g1], ["ʷ", g1], ["·", g2], ["ˬ", g1], ["⸒", g2], ["‚", g1]];
  for (let y = 2; y <= rows; y++) {
    for (let x = 1; x < cols; x++) {
      const h = hash(`${x},${y}`) % 1000;
      if (h < 38) items.push({ y, x, s: `${tufts[h % tufts.length][1]}${tufts[h % tufts.length][0]}` });
      else if (h < 41) items.push({ y, x, s: `${night ? C.dim : h % 2 ? C.pink : C.yellow}${h % 3 ? "✿" : "❀"}` });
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
    herds = yardHerds(boardRows(findLeads(runs, agents), forYouByRun(runs), {}, loadPunted()), agents);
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
  const roll = Math.random();
  const anywhere = () => ({ cx: (f.x0 + f.x1) / 2, cy: (f.y0 + f.y1) / 2, rx: (f.x1 - f.x0) / 2, ry: (f.y1 - f.y0) / 2 });
  if (m.lead) ({ cx, cy, rx, ry } = roll < 0.25 ? anywhere() : camp(m.herd, n)); // now and then, a trip
  else if (roll < 0.15) ({ cx, cy, rx, ry } = anywhere()); // wander off
  else if (roll < 0.25) {
    // Go and see someone, maybe from another run.
    const others = Object.values(mons).filter((o) => o !== w);
    const o = others[Math.floor(Math.random() * others.length)];
    ({ cx, cy } = o ? { cx: o.x + (Math.random() < 0.5 ? -8 : 8), cy: o.y } : camp(m.herd, n));
    rx = 2; ry = 1;
  } else {
    const lead = mons[m.leadBlock];
    ({ cx, cy } = lead ? { cx: lead.x, cy: lead.y } : camp(m.herd, n));
    rx = Math.min(14, cols / 3); ry = 4;
  }
  return { tx: Math.round(clamp(cx + rand(-rx, rx), f.x0, f.x1)), ty: Math.round(clamp(cy + rand(-ry, ry), f.y0, f.y1)) };
}

function move(m, w, mood, now) {
  const walks = mood === "working" || mood === "idle";
  if (w.moving) {
    const t = clamp((now - w.start) / w.dur, 0, 1);
    // Ease in and out, so they set off and arrive gently.
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    w.x = w.fx + (w.tx - w.fx) * e;
    w.y = w.fy + (w.ty - w.fy) * e;
    if (t >= 1 || !walks) {
      w.moving = false;
      if (t >= 1 && Math.random() < 0.2) w.hopUntil = now + 450; // a happy little hop
      w.pauseUntil = now + (mood === "working" ? rand(400, 2200) : rand(3000, 11000));
    }
  } else if (walks && now >= w.pauseUntil) {
    const { tx, ty } = pickTarget(m, w, now);
    const dist = Math.hypot(tx - w.x, (ty - w.y) * 2);
    if (dist >= 3) {
      Object.assign(w, { fx: w.x, fy: w.y, tx, ty, start: now, moving: true, dur: (dist / (SPEED[mood] ?? SPEED.idle)) * 1000 });
      if (Math.abs(tx - w.x) >= 1) w.dir = tx > w.x ? "r" : "l";
    } else w.pauseUntil = now + rand(800, 2500);
  }
  const f = field();
  w.x = clamp(w.x, f.x0, f.x1);
  w.y = clamp(w.y, f.y0, f.y1);
}

const spriteAt = (row, col) => hitAt(Object.entries(mons).filter(([, w]) => w.rect).map(([key, w]) => ({ key, ...w.rect })), row, col);

// Which frame it shows, how big, and where: sets w.img, w.place (kitty) and w.rect (cells).
function pose(w, now) {
  const evolving = w.evolveUntil > now;
  // While evolving it flickers between the old form and the new one.
  const dex = evolving && w.prev && Math.floor(now / 250) % 2 ? w.prev : w.dex;
  const a = croppedAnimsOf(dex);
  const anim = a[animKey(evolving ? "blocked" : w.mood, w.dir)] ?? a.idleR ?? a.walkR;
  if (!anim) {
    // Not downloaded yet: fetch it once in the background, then draw it.
    if (!fetching.has(dex)) {
      fetching.add(dex);
      loadSprite(dex).then(() => forget(dex), () => {});
    }
    w.rect = null;
    return;
  }
  if (now >= w.frameAt) { w.frame = (w.frame + 1) % anim.frames.length; w.frameAt = now + (anim.delays[w.frame] ?? 125); }
  w.img = anim.frames[w.frame % anim.frames.length];
  const { cols: c, rows: r } = spriteCells(anim.w, anim.h, PX_PER_ROW, cell.h / cell.w);
  // Needs you: a little bounce, in pixels, not whole rows.
  const hop = w.mood === "blocked" ? -Math.abs(Math.sin(now / 160)) * 0.6
    : w.hopUntil > now ? -Math.sin(((w.hopUntil - now) / 450) * Math.PI) * 0.5 : 0;
  const left = w.x - c / 2, top = w.y - r + 1 + hop;
  const col = Math.floor(left), row = Math.floor(top);
  const off = { x: Math.min(cell.w - 1, Math.round((left - col) * cell.w)), y: Math.min(cell.h - 1, Math.round((top - row) * cell.h)) };
  w.place = { col: Math.max(1, col), row: Math.max(1, row), off, cols: c, rows: r };
  w.rect = { x: Math.max(1, col), y: Math.max(1, row), cols: c, rows: r };
}

// ---------- life in the meadow ----------
// Butterflies by day, fireflies by night. Each is a pure function of the time, so they cost
// nothing to keep: a slow drift across the pane with a little wobble.
function critters(now) {
  const night = isNight();
  const n = Math.max(2, Math.round((cols * rows) / (night ? 500 : 900)));
  const out = [];
  for (let i = 0; i < n; i++) {
    const seed = hash(`critter${i}`);
    const speed = (night ? 0.4 : 1.2) + (seed % 100) / 100; // columns per second
    const t = now / 1000;
    const span = cols + 6;
    const x = Math.floor((((seed % span) + (seed % 2 ? 1 : -1) * speed * t) % span + span) % span) - 2;
    const y = Math.round(3 + (seed % Math.max(1, rows - 4)) + Math.sin(t * (0.6 + (seed % 7) / 10) + i) * 2);
    if (night) {
      if (Math.sin(t * 1.7 + i * 2.3) > -0.2) out.push({ y, x, s: `${C.firefly}${Math.sin(t * 3 + i) > 0.5 ? "•" : "·"}` });
    } else out.push({ y, x, s: `${seed % 2 ? C.pink : C.sky}${Math.floor(t * 4 + i) % 2 ? "ʚɞ" : "ᵔᵔ"}` });
  }
  return out;
}

// Floating text (♪, ♥, +xp) that rises and fades.
function float(x, y, s, life = 1600) { effects.push({ x, y, s, born: Date.now(), life }); }

// Two resting Pokémon close together turn to each other, and one of them says something.
function meetings(all, now) {
  if (now < nextMeet) return;
  nextMeet = now + 700;
  const resting = all.map((m) => ({ m, w: mons[m.address] })).filter(({ w }) => w?.rect && !w.moving && (w.mood === "idle" || w.mood === "working"));
  for (let i = 0; i < resting.length; i++) {
    for (let j = i + 1; j < resting.length; j++) {
      const a = resting[i], b = resting[j];
      if (Math.abs(a.w.x - b.w.x) > 12 || Math.abs(a.w.y - b.w.y) > 2 || Math.random() > 0.25) continue;
      a.w.dir = b.w.x > a.w.x ? "r" : "l";
      b.w.dir = a.w.x > b.w.x ? "r" : "l";
      const same = a.m.herd === b.m.herd;
      const who = Math.random() < 0.5 ? a.w : b.w;
      float(who.rect.x + Math.floor(who.rect.cols / 2), who.rect.y - 1, same ? `${C.sky}♪` : `${C.pink}♥`);
      a.w.pauseUntil = b.w.pauseUntil = now + rand(2000, 4000); // stay and chat a moment
      return;
    }
  }
}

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
  if (redraw) { freeAll(); out += "\x1b[2J"; lastCells = new Map(); lastTip = null; redraw = false; }
  if (cols < MIN_COLS) {
    if (Object.keys(shown).length) freeAll();
    if (lastCells.size) { out += "\x1b[2J"; lastCells = new Map(); }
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
      const x = clamp(c.cx + rand(-c.rx, c.rx), f.x0, f.x1), y = clamp(c.cy + rand(-c.ry, c.ry), f.y0, f.y1);
      w = mons[m.address] = { x, y, fx: x, fy: y, tx: x, ty: y, moving: false, pauseUntil: now + rand(200, 2500), dir: Math.random() < 0.5 ? "l" : "r", frame: 0, frameAt: 0, lastActive: now, dex: p.dex, line: p.line };
    }
    if (w.dex !== p.dex) {
      // The same line reaching a later form evolves; a different line (reassigned once the
      // agent's session is known) just takes its place.
      if (w.line === p.line && p.dex > w.dex) { w.prev = w.dex; w.evolveUntil = now + EVOLVE_MS; }
      w.dex = p.dex;
    }
    const sameLine = w.line === p.line;
    w.line = p.line;
    if (sameLine && w.xp != null && p.xp > w.xp && w.rect) float(w.rect.x + Math.floor(w.rect.cols / 2) - 2, w.rect.y - 1, `${C.green}${C.bold}+${p.xp - w.xp} xp`, 2500);
    w.xp = p.xp;
    if (m.mood === "working") w.lastActive = now;
    w.mood = m.mood === "idle" && now - w.lastActive > SLEEP_AFTER ? "sleep" : m.mood;
    move(m, w, w.evolveUntil > now ? "evolving" : w.mood, now);
    pose(w, now);
  }
  for (const addr of Object.keys(mons)) if (!live.has(addr)) delete mons[addr];
  meetings(all, now);

  // Which Pokémon the mouse is over: the frontmost (lowest) one.
  const hovered = hover && all.find((m) => m.address === spriteAt(hover.row, hover.col));

  // Text layer: meadow, then marks over heads, then the tooltip. Written only when it changes.
  const items = [...scenery(), ...critters(now)];
  for (let i = effects.length - 1; i >= 0; i--) {
    const e = effects[i], age = (now - e.born) / e.life;
    if (age >= 1) { effects.splice(i, 1); continue; }
    items.push({ y: Math.round(e.y - age * 3), x: e.x, s: e.s });
  }
  for (const m of all) {
    const w = mons[m.address];
    if (!w?.rect) continue;
    const r = w.rect, mid = r.x + Math.floor(r.cols / 2);
    if (w.evolveUntil > now) {
      const s = Math.floor(now / 200) % 2 ? "✦" : "✧";
      items.push({ y: r.y - 1, x: mid, s: `${C.yellow}${s}` }, { y: r.y + 1, x: r.x - 1, s: `${C.sky}${s}` }, { y: r.y + r.rows - 1, x: r.x + r.cols, s: `${C.pink}${s}` });
    } else if (w.mood === "blocked") items.push({ y: r.y - 1, x: mid, s: `${C.peach}${C.bold}!` });
    else if (w.mood === "sleep" && Math.floor(now / 900) % 3) items.push({ y: r.y - (Math.floor(now / 900) % 3) + 1, x: r.x + r.cols, s: `${C.dim}ᶻ` });
  }
  const tipFor = hovered ?? all.find((m) => mons[m.address]?.evolveUntil > now);
  if (tipFor && mons[tipFor.address]?.rect) {
    const w = mons[tipFor.address], r = w.rect;
    const tip = ` ${tooltip(tipFor, w)} `;
    const len = vis(tip);
    const y = r.y - 2 >= 1 ? r.y - 2 : r.y + r.rows;
    const x = clamp(r.x + Math.floor(r.cols / 2) - Math.floor(len / 2), 1, Math.max(1, cols - len));
    items.push({ y, x, s: `\x1b[48;2;30;30;46m${tip}\x1b[49m`, tip: true });
  }
  // Only cells that changed are written: the meadow stays put while things move over it.
  const cells = new Map();
  let tip = null;
  for (const it of items) {
    if (it.y < 1 || it.y > rows || it.x < 1 || (!it.tip && it.x >= cols)) continue;
    if (it.tip) { tip = it; continue; }
    cells.set(`${it.y},${it.x}`, { s: it.s, n: vis(it.s), y: it.y, x: it.x }); // later items win
  }
  const tipN = tip ? vis(tip.s) : 0;
  const underTip = (c) => tip && c.y === tip.y && c.x + c.n > tip.x && c.x < tip.x + tipN;
  for (const [k, c] of lastCells) {
    if (cells.has(k)) continue;
    out += `\x1b[${c.y};${c.x}H${" ".repeat(c.n)}`;
    // A wide one may have covered neighbours that didn't change: draw those again.
    if (c.n > 1) for (let i = 1; i < c.n; i++) lastCells.delete(`${c.y},${c.x + i}`);
  }
  for (const [k, c] of cells) if (lastCells.get(k)?.s !== c.s && !underTip(c)) out += `\x1b[${c.y};${c.x}H${c.s}${C.off}`;
  if (tip) out += `\x1b[${tip.y};${tip.x}H${tip.s}${C.off}`;
  // Where last frame's label was, put the meadow back.
  if (lastTip && (!tip || lastTip.y !== tip.y || lastTip.x !== tip.x || lastTip.n > tipN)) {
    out += `\x1b[${lastTip.y};${lastTip.x}H${" ".repeat(lastTip.n)}`;
    for (const [, c] of cells) if (c.y === lastTip.y && c.x + c.n > lastTip.x && c.x < lastTip.x + lastTip.n && !underTip(c)) out += `\x1b[${c.y};${c.x}H${c.s}${C.off}`;
    if (tip) out += `\x1b[${tip.y};${tip.x}H${tip.s}${C.off}`;
  }
  lastTip = tip ? { y: tip.y, x: tip.x, n: tipN } : null;
  lastCells = cells;

  // Sprites: placed only when their frame or position changes; lower feet in front.
  for (const m of all) {
    const w = mons[m.address];
    if (!w?.rect) continue;
    if (!kitty) {
      const col = w.mood === "blocked" ? C.peach : w.mood === "working" ? C.green : C.dim;
      out += `\x1b[${Math.round(w.y)};${Math.round(w.x)}H${col}${w.dir === "r" ? "o>" : "<o"}${C.off}`;
      continue;
    }
    const [img, send] = images.id(w.img);
    const { col, row, off, cols: c, rows: r } = w.place;
    const at = `${img} ${col} ${row} ${off.x} ${off.y} ${c} ${r}`;
    const was = shown[m.address];
    if (was?.at === at) continue;
    out += send;
    // A new frame is a new image, so its old placement goes; the same frame just moves.
    if (was && was.img !== img) out += kittyUnplace(was.img, was.pid);
    const pid = was?.pid ?? nextPid++;
    out += kittyPlace(img, pid, row, col, { cols: c, rows: r }, 10 + Math.round(w.y * 4) + (m.lead ? 1 : 0), off);
    shown[m.address] = { img, pid, at };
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
    const px = k.match(/\x1b\[6;(\d+);(\d+)t/); // the cell size answer: height; width in pixels
    if (px && +px[1] > 0 && +px[2] > 0) { cell = { h: +px[1], w: +px[2] }; redraw = true; }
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
  process.stdout.write("\x1b[16t"); // ask for the cell size in pixels
  await poll();
  payXp();
  setInterval(poll, POLL_MS);
  setInterval(payXp, XP_MS);
  setInterval(frame, TICK_MS);
}

main().catch((e) => { process.stdout.write("\x1b[?25h"); console.error(e); process.exit(1); });
