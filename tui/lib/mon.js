// mon.js: what the Pokémon strip and the workstation yard share: which Pokémon each agent
// gets, its animation frames, sending frames to the terminal once, and the walk.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadBox, levelOf } from "./box.js";
import { evolve, BASES, EVOLVE_AT } from "./workflow.js";
import { appHome } from "./host.js";
import { extractFrames, getFrameDelays, kittyTransmit } from "../kitty.js";

const DATA = join(appHome(), "data/pokemon-agents/sprites");
const SPEED = { working: 5, idle: 2 }; // columns per second

export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rand = (lo, hi) => lo + Math.random() * (hi - lo);

// One Pokémon line per agent, never two the same on screen. An agent the box remembers (by its
// session name) keeps its line; others get a line with XP in the box, else a first form.
// entries: [{ address, session? }]. Returns { address: { line, level, dex } }, dex being the
// form the line has reached at its level.
export function assign(entries, box = loadBox()) {
  const used = new Set();
  const out = {};
  const remembered = (e) => (e.session ? box.sessions[e.session]?.line : undefined);
  for (const e of entries) { const l = remembered(e); if (l != null && !used.has(l)) { used.add(l); out[e.address] = l; } }
  for (const e of entries) {
    if (e.address in out) continue;
    const boxed = Object.keys(box.xp).map(Number).filter((l) => box.xp[l] > 0 && !used.has(l)).sort((x, y) => x - y);
    let id;
    if (boxed.length) id = boxed[hash(e.address) % boxed.length];
    else {
      let k = hash(e.address) % BASES.length;
      for (let i = 0; i < BASES.length && used.has(BASES[k]); i++) k = (k + 1) % BASES.length;
      id = BASES[k];
    }
    used.add(id);
    out[e.address] = id;
  }
  for (const e of entries) {
    const line = out[e.address];
    const level = levelOf(box, line);
    out[e.address] = { line, level, dex: evolve(line, level, hash(e.address)), xp: box.xp[line] ?? 0 };
  }
  return out;
}

// The next level this line evolves at, or null when it has no further form.
export function nextEvolution(line, level, seed) {
  for (const at of EVOLVE_AT) if (level < at && evolve(line, at, seed) !== evolve(line, level, seed)) return at;
  return null;
}

// A Pokémon's animations: { walkR, walkL, idleR, idleL, sleep } each { frames: [png], delays }.
const anims = {};
export function animsOf(dex) {
  if (anims[dex]) return anims[dex];
  const dir = join(DATA, String(dex).padStart(4, "0"));
  const out = {};
  for (const k of ["walkR", "walkL", "idleR", "idleL", "sleep"]) {
    const gif = join(dir, `${k}.gif`);
    if (!existsSync(gif)) continue;
    const frames = extractFrames(gif);
    if (frames.length) out[k] = { frames, delays: getFrameDelays(gif) };
  }
  return (anims[dex] = out);
}

// Which animation a mood shows: walking while working or idle, standing when it needs you or
// is done, asleep when it has been idle a long time.
export function animKey(mood, dir) {
  if (mood === "sleep") return "sleep";
  if (mood === "working" || mood === "idle") return dir === "r" ? "walkR" : "walkL";
  return dir === "r" ? "idleR" : "idleL";
}

// Kitty images: each frame PNG is sent once with an id and then only placed. `id(path)`
// returns [imageId, escape codes to send first ("" once sent)]. `reset()` forgets them all,
// after the screen's images were freed.
export function imageCache(first = 1000) {
  let next = first;
  const ids = new Map();
  return {
    id(path) {
      if (ids.has(path)) return [ids.get(path), ""];
      const id = next++;
      ids.set(path, id);
      return [id, kittyTransmit(path, id)];
    },
    reset() { ids.clear(); },
  };
}

// The walk: a Pokémon `m` ({ x, from, target, dir, moving, start, dur, pauseUntil }) wanders
// between columns lo and hi while working (fast) or idle (slow), and stands still otherwise.
export function newWalker(x, now = Date.now()) {
  return { x, from: x, target: x, dir: Math.random() < 0.5 ? "l" : "r", moving: false, start: 0, dur: 0, pauseUntil: now + rand(300, 2500) };
}
export function step(m, mood, lo, hi, now = Date.now()) {
  const walks = mood === "working" || mood === "idle";
  if (m.moving) {
    const f = clamp((now - m.start) / m.dur, 0, 1);
    m.x = Math.round(m.from + (m.target - m.from) * f);
    if (f >= 1 || !walks) {
      m.moving = false;
      m.target = m.x;
      m.pauseUntil = now + (mood === "working" ? rand(300, 1800) : rand(4000, 12000));
    }
  } else if (walks && now >= m.pauseUntil && hi > lo) {
    let target = clamp(Math.round(rand(lo, hi)), lo, hi);
    if (Math.abs(target - m.x) >= 3) {
      Object.assign(m, { from: m.x, target, dir: target > m.x ? "r" : "l", start: now, moving: true,
        dur: (Math.abs(target - m.x) / (SPEED[mood] ?? SPEED.idle)) * 1000 });
    } else m.pauseUntil = now + rand(1000, 3000);
  }
  if (!m.moving) m.x = m.target = clamp(m.x, lo, hi);
  return m;
}
