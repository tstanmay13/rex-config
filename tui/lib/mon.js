// mon.js: what the Pokémon strip and the workstation yard share: which Pokémon each agent
// gets, its animation frames, sending frames to the terminal once.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { join } from "node:path";
import { loadBox, levelOf } from "./box.js";
import { evolve, BASES, EVOLVE_AT } from "./workflow.js";
import { appHome } from "./host.js";
import { extractFrames, extractCropped, getFrameDelays, kittyTransmit } from "../kitty.js";

const DATA = join(appHome(), "data/pokemon-agents/sprites");

export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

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

// The yard's animations: like animsOf, but each cropped to the box the Pokémon fills (from the
// sprite's meta.json), with that box's size in pixels: { frames, delays, w, h }. Empty when the
// sprite isn't on disk yet; forget(dex) drops the cache once it has been downloaded.
const cropped = {};
export function croppedAnimsOf(dex) {
  if (cropped[dex]) return cropped[dex];
  const dir = join(DATA, String(dex).padStart(4, "0"));
  let meta = {};
  try { meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")); } catch { /* no boxes: use whole frames */ }
  const out = {};
  for (const k of ["walkR", "walkL", "idleR", "idleL", "sleep"]) {
    const gif = join(dir, `${k}.gif`);
    if (!existsSync(gif)) continue;
    const box = meta[k]?.box;
    const frames = box ? extractCropped(gif, box) : extractFrames(gif);
    if (!frames.length) continue;
    // Frame delays come from ImageMagick, which blocks; keep them beside the frames.
    const cache = join(dirname(frames[0]), "delays.json");
    let delays;
    try { delays = JSON.parse(readFileSync(cache, "utf8")); } catch {
      delays = getFrameDelays(gif);
      try { writeFileSync(cache, JSON.stringify(delays)); } catch { /* read-only: ask again next time */ }
    }
    out[k] = { frames, delays, w: box?.w ?? meta[k]?.w ?? 80, h: box?.h ?? meta[k]?.h ?? 80 };
  }
  return (cropped[dex] = out);
}
export function forget(dex) { delete cropped[dex]; delete anims[dex]; }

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
