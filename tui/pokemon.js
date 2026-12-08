#!/usr/bin/env node
// Pokemon agents TUI strip for Rex: draws each Claude agent as a walking
// PMDCollab sprite in a short bottom split. Kitty graphics when available,
// half-block fallback when --ansi is passed or the kitty query fails.
//
// Usage: node tui/pokemon.js [--session LABEL] [--ansi]

import { listAgents } from "./agents.js";
import { NAMES, COUNT, nameOf, dexNo } from "./lib/names.js";
import { loadBox, levelOf } from "./lib/box.js";
import { mapAgents, evolve, lineOf, BASES } from "./lib/workflow.js";
import {
  queryKitty, extractFrames, getFrameDelays,
  kittyTransmit, kittyPlace, kittyUnplace, kittyFreeAll,
} from "./kitty.js";
import { imageCache } from "./lib/mon.js";
import { loadSprite } from "./lib/sprites.js";
import { exec, appHome } from "./lib/host.js";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// Keep a position at the same fraction of the width when the pane is resized.
const rescale = (x, from, to) => (!from || from === to ? x : Math.round((x / from) * to));

// --- Constants ---
const SLOT = 20;        // columns per Pokemon slot
const SPEED = { working: 5, idle: 2 }; // cols per second
const SLEEP_AFTER = 3 * 60 * 1000;
const POLL_INTERVAL = 3000;
const FRAME_INTERVAL = 125; // ~8 fps
const DATA = join(appHome(), "data/pokemon-agents/sprites");

// --- Args ---
const args = process.argv.slice(2);
const sessionFilter = args.includes("--session") ? args[args.indexOf("--session") + 1] : null;
const forceAnsi = args.includes("--ansi");

// --- Terminal size ---
let cols = process.stdout.columns || 80;
let rows = process.stdout.rows || 6;
// On resize, keep every Pokemon at the same fraction of the width, and redraw from scratch:
// old placements and labels sit at cells that no longer line up.
process.stdout.on("resize", () => {
  const was = cols;
  cols = process.stdout.columns || 80;
  rows = process.stdout.rows || 6;
  for (const m of Object.values(mons)) {
    m.x = rescale(m.x, was, cols);
    m.from = rescale(m.from, was, cols);
    m.target = rescale(m.target, was, cols);
  }
  redraw = true;
});

// --- State ---
let agentList = [];
let useKitty = false;
const mons = {}; // address -> { x, dir, moving, target, from, start, dur, pauseUntil, mood, lastActive }
const spriteFrames = {}; // dex -> { frames: [path], delays: [ms], current: 0 }
const placements = {}; // address -> { pid, img }: where its sprite is shown now
const images = imageCache(1000); // each frame is sent once, then only placed
let nextPid = 1;
let redraw = true; // clear the screen and send every image again on the next frame

// --- Helpers ---
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rand = (lo, hi) => lo + Math.random() * (hi - lo);

// --- Agent -> Pokemon assignment (simplified from main.js) ---
function assign(list) {
  const box = loadBox();
  const used = new Set();
  const ids = {};
  for (const a of list) {
    const boxed = Object.keys(box.xp).map(Number).filter((l) => box.xp[l] > 0 && !used.has(l)).sort((x, y) => x - y);
    let id;
    if (boxed.length) {
      id = boxed[hash(a.address) % boxed.length];
    } else {
      let k = hash(a.address) % BASES.length;
      for (let i = 0; i < BASES.length && used.has(BASES[k]); i++) k = (k + 1) % BASES.length;
      id = BASES[k];
    }
    ids[a.address] = id;
    used.add(id);
  }
  return ids;
}

// --- Mood ---
function moodOf(a, now) {
  if (a.status === "blocked") return "blocked";
  if (a.status === "done") return "done";
  if (a.status === "working") return "working";
  const m = mons[a.address];
  if (m && m.lastActive && now - m.lastActive > SLEEP_AFTER) return "sleep";
  return "idle";
}

// --- Sprite loading ---
function loadSpriteFrames(dexId) {
  if (spriteFrames[dexId]) return;
  const pad = String(dexId).padStart(4, "0");
  const dir = join(DATA, pad);

  // Try walk right GIF first
  for (const anim of ["walkR", "idleR", "sleep"]) {
    const gif = join(dir, `${anim}.gif`);
    if (existsSync(gif)) {
      const frames = extractFrames(gif);
      if (frames.length > 0) {
        spriteFrames[dexId] = spriteFrames[dexId] ?? {};
        spriteFrames[dexId][anim] = {
          frames,
          delays: getFrameDelays(gif),
          current: 0,
        };
      }
    }
  }

  // Also load walkL
  const walkL = join(dir, "walkL.gif");
  if (existsSync(walkL)) {
    const frames = extractFrames(walkL);
    if (frames.length > 0) {
      spriteFrames[dexId] = spriteFrames[dexId] ?? {};
      spriteFrames[dexId].walkL = {
        frames,
        delays: getFrameDelays(walkL),
        current: 0,
      };
    }
  }

  // idleL
  const idleL = join(dir, "idleL.gif");
  if (existsSync(idleL)) {
    const frames = extractFrames(idleL);
    if (frames.length > 0) {
      spriteFrames[dexId] = spriteFrames[dexId] ?? {};
      spriteFrames[dexId].idleL = {
        frames,
        delays: getFrameDelays(idleL),
        current: 0,
      };
    }
  }
}

function getAnimKey(mood, dir) {
  if (mood === "sleep") return "sleep";
  if (mood === "working" || mood === "idle") {
    return dir === "r" ? "walkR" : "walkL";
  }
  // blocked, done -> idle animation
  return dir === "r" ? "idleR" : "idleL";
}

// --- Movement tick ---
function tick() {
  const now = Date.now();
  const lo = Math.floor(SLOT / 2);
  const hi = Math.max(lo, cols - Math.floor(SLOT / 2));

  for (const a of agentList) {
    let m = mons[a.address];
    if (!m) {
      const idx = agentList.indexOf(a);
      const x = clamp(Math.floor(((idx + 0.5) / agentList.length) * cols + rand(-3, 3)), lo, hi);
      m = mons[a.address] = {
        x, from: x, target: x, dir: Math.random() < 0.5 ? "l" : "r",
        moving: false, start: 0, dur: 0,
        pauseUntil: now + rand(300, 2500),
        mood: null, lastActive: now,
      };
    }

    const mood = moodOf(a, now);
    if (a.status === "working") m.lastActive = now;
    m.mood = mood;

    if (m.moving) {
      const f = clamp((now - m.start) / m.dur, 0, 1);
      if (f >= 1) {
        m.moving = false;
        m.x = m.target;
        m.pauseUntil = now + (mood === "working" ? rand(300, 1800) : rand(4000, 12000));
      } else if (mood !== "working" && mood !== "idle") {
        m.x = m.target = Math.round(m.from + (m.target - m.from) * f);
        m.moving = false;
      } else {
        m.x = Math.round(m.from + (m.target - m.from) * f);
      }
    } else if ((mood === "working" || mood === "idle") && now >= m.pauseUntil && hi > lo) {
      let target = Math.round(rand(lo, hi));
      if (Math.abs(target - m.x) < 5) target = m.x + (target >= m.x ? 5 : -5);
      target = clamp(target, lo, hi);
      if (Math.abs(target - m.x) >= 3) {
        m.from = m.x;
        m.target = target;
        m.dir = target > m.x ? "r" : "l";
        m.start = now;
        m.dur = (Math.abs(target - m.x) / (SPEED[mood] ?? SPEED.idle)) * 1000;
        m.moving = true;
      } else {
        m.pauseUntil = now + rand(1000, 3000);
      }
    }
    if (!m.moving && (m.x < lo || m.x > hi)) m.x = m.target = clamp(m.x, lo, hi);
  }

  // Clean up departed agents
  const live = new Set(agentList.map((a) => a.address));
  for (const k of Object.keys(mons)) {
    if (!live.has(k)) delete mons[k];
  }
}

// --- Rendering ---
function clearScreen() {
  process.stdout.write("\x1b[2J\x1b[H");
}

function hideCursor() {
  process.stdout.write("\x1b[?25l");
}

function showCursor() {
  process.stdout.write("\x1b[?25h");
}

function enableMouse() {
  process.stdout.write("\x1b[?1000h\x1b[?1006h"); // SGR mouse mode
}

function disableMouse() {
  process.stdout.write("\x1b[?1000l\x1b[?1006l");
}

function render() {
  const now = Date.now();
  const box = loadBox();
  const picks = assign(agentList);
  let buf = "\x1b[H"; // move to top-left
  if (redraw) {
    // Free every image and placement; they are sent again as they are drawn.
    if (useKitty) buf += kittyFreeAll();
    images.reset();
    for (const k of Object.keys(placements)) delete placements[k];
    buf += "\x1b[2J";
    redraw = false;
  }
  // Text rows are redrawn each frame; clear them so old labels don't stay behind.
  if (useKitty) for (let r = 1; r <= rows; r++) buf += `\x1b[${r};1H\x1b[2K`;

  // Ground line at row (rows - 2), names at row (rows - 1)
  const groundRow = Math.max(1, rows - 2);
  const nameRow = rows;

  // Draw each agent
  const sorted = [...agentList].sort((a, b) => (mons[a.address]?.x ?? 0) - (mons[b.address]?.x ?? 0));

  if (useKitty) {
    // Kitty graphics mode
    buf += renderKitty(sorted, picks, box, groundRow, nameRow, now);
  } else {
    // Half-block / text fallback
    buf += renderText(sorted, picks, box, groundRow, nameRow, now);
  }

  process.stdout.write(buf);
}

function renderKitty(sorted, picks, box, groundRow, nameRow, now) {
  let buf = "";

  for (const a of sorted) {
    const m = mons[a.address];
    if (!m) continue;
    const dexId = picks[a.address];
    if (!dexId) continue;

    const evolved = evolve(dexId, levelOf(box, lineOf(dexId)), hash(a.address));
    loadSpriteFrames(evolved);
    const sprite = spriteFrames[evolved];

    const animKey = getAnimKey(m.mood, m.dir);
    const anim = sprite?.[animKey] ?? sprite?.idleR ?? sprite?.walkR;

    if (anim && anim.frames.length > 0) {
      // Advance frame
      anim.current = (anim.current + 1) % anim.frames.length;
      const framePath = anim.frames[anim.current];

      // Move this agent's placement to the new frame: remove the old one, place the new.
      const [img, send] = images.id(framePath);
      buf += send;
      const was = placements[a.address];
      if (was) buf += kittyUnplace(was.img, was.pid);
      const pid = was?.pid ?? nextPid++;
      const spriteRow = Math.max(1, groundRow - 3);
      buf += kittyPlace(img, pid, spriteRow, Math.max(1, m.x - 4));
      placements[a.address] = { img, pid };
    }

    // Name + level under sprite
    const line = lineOf(picks[a.address]);
    const level = levelOf(box, line);
    const label = truncate(`${a.space_name}:${nameOf(evolved)} Lv${level}`, SLOT);
    buf += `\x1b[${nameRow};${Math.max(1, m.x - Math.floor(label.length / 2))}H`;
    buf += `\x1b[90m${label}\x1b[0m`;
  }

  // Agents that left: remove their sprites.
  const here = new Set(sorted.map((a) => a.address));
  for (const [addr, p] of Object.entries(placements)) if (!here.has(addr)) { buf += kittyUnplace(p.img, p.pid); delete placements[addr]; }

  // Status indicators
  for (const a of sorted) {
    const m = mons[a.address];
    if (!m) continue;
    const indicator = moodIndicator(m.mood);
    if (indicator) {
      buf += `\x1b[${Math.max(1, (groundRow - 4))};${Math.max(1, m.x)}H${indicator}`;
    }
  }

  return buf;
}

function renderText(sorted, picks, box, groundRow, nameRow, now) {
  let buf = "";

  // Clear the display area
  for (let r = 1; r <= rows; r++) {
    buf += `\x1b[${r};1H\x1b[2K`;
  }

  // Ground line
  buf += `\x1b[${groundRow};1H\x1b[90m${"─".repeat(cols)}\x1b[0m`;

  for (const a of sorted) {
    const m = mons[a.address];
    if (!m) continue;
    const dexId = picks[a.address];
    if (!dexId) continue;

    const evolved = evolve(dexId, levelOf(box, lineOf(dexId)), hash(a.address));
    const line = lineOf(picks[a.address]);
    const level = levelOf(box, line);

    // Draw Pokemon as a small text representation above ground line
    const spriteRow = Math.max(1, groundRow - 1);
    const col = Math.max(1, Math.min(cols - 2, m.x));

    // Simple text sprite based on mood
    const sprite = textSprite(m.mood, m.dir, evolved);
    buf += `\x1b[${spriteRow};${col}H${sprite}`;

    // Mood indicator above sprite
    const indicator = moodIndicator(m.mood);
    if (indicator && spriteRow > 1) {
      buf += `\x1b[${spriteRow - 1};${col}H${indicator}`;
    }

    // Name label below ground
    const label = truncate(`${nameOf(evolved)} Lv${level}`, SLOT - 2);
    const labelCol = Math.max(1, Math.min(cols - label.length, col - Math.floor(label.length / 2) + 1));
    buf += `\x1b[${nameRow};${labelCol}H\x1b[36m${label}\x1b[0m`;

    // Session label on the top row
    const sessLabel = truncate(a.space_name, SLOT - 2);
    const sessCol = Math.max(1, Math.min(cols - sessLabel.length, col - Math.floor(sessLabel.length / 2) + 1));
    buf += `\x1b[1;${sessCol}H\x1b[33m${sessLabel}\x1b[0m`;
  }

  if (sorted.length === 0) {
    const msg = "No Claude agents found. Start a Claude session in Rex.";
    buf += `\x1b[${Math.floor(rows / 2)};${Math.max(1, Math.floor((cols - msg.length) / 2))}H\x1b[90m${msg}\x1b[0m`;
  }

  return buf;
}

function textSprite(mood, dir, dexId) {
  // Simple 2-char text representation
  const arrow = dir === "r" ? ">" : "<";
  if (mood === "sleep") return "\x1b[90mz_\x1b[0m";
  if (mood === "working") return `\x1b[32m${arrow}o\x1b[0m`;
  if (mood === "blocked") return `\x1b[31m!o\x1b[0m`;
  if (mood === "done") return "\x1b[32m*o\x1b[0m";
  return `\x1b[37m${arrow}o\x1b[0m`; // idle
}

function moodIndicator(mood) {
  if (mood === "blocked") return "\x1b[31;1m!\x1b[0m";
  if (mood === "done") return "\x1b[32;1m✓\x1b[0m";
  if (mood === "sleep") return "\x1b[90mz\x1b[0m";
  return null;
}

function truncate(s, max) {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

// --- Mouse handling ---
function handleMouse(data) {
  // SGR mouse: ESC [ < button ; col ; row M/m
  const str = data.toString();
  const match = str.match(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
  if (!match) return;
  const [, btn, mcol, mrow, type] = match;
  if (type !== "M" || btn !== "0") return; // only left click press

  const clickCol = Number(mcol);
  // Find which agent was clicked
  for (const a of agentList) {
    const m = mons[a.address];
    if (!m) continue;
    if (Math.abs(m.x - clickCol) <= Math.floor(SLOT / 2)) {
      // Focus this agent's block
      exec("rex", ["focus", a.address]).catch(() => {});
      break;
    }
  }
}

// --- Main loop ---
async function main() {
  // Detect kitty
  if (!forceAnsi && process.stdout.isTTY) {
    try {
      useKitty = await queryKitty();
    } catch {
      useKitty = false;
    }
  }

  hideCursor();
  enableMouse();
  clearScreen();

  // Handle stdin for mouse events
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  process.stdin.on("data", (data) => {
    const str = data.toString();
    // Quit on q or Ctrl-C
    if (str === "q" || str === "\x03") {
      cleanup();
      process.exit(0);
    }
    handleMouse(data);
  });

  // Poll agents
  async function pollAgents() {
    try {
      agentList = await listAgents(sessionFilter);
    } catch (e) {
      // Keep previous list on error
    }
  }

  await pollAgents();
  const pollTimer = setInterval(pollAgents, POLL_INTERVAL);

  // Animation loop
  const frameTimer = setInterval(() => {
    tick();
    render();
  }, FRAME_INTERVAL);

  // Cleanup on exit
  function cleanup() {
    clearInterval(pollTimer);
    clearInterval(frameTimer);
    disableMouse();
    showCursor();
    if (useKitty) process.stdout.write(kittyFreeAll());
    process.stdout.write("\x1b[2J\x1b[H");
  }

  process.on("SIGINT", () => { cleanup(); process.exit(0); });
  process.on("SIGTERM", () => { cleanup(); process.exit(0); });
  process.on("exit", cleanup);
}

main().catch((e) => {
  showCursor();
  console.error(e);
  process.exit(1);
});
