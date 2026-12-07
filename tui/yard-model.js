// yard-model.js: the workstation's Pokémon yard, as pure functions. Each orchestrator and its
// workers form a herd with a camp somewhere in the field. No I/O here, so it can be tested.

import { needsYou } from "./workstation-model.js";

const MOOD = { perm: "blocked", ask: "blocked", working: "working", turn: "idle", idle: "idle", gone: "sleep" };

// rows: boardRows() for the leads. agents: listAgents(). Workers are the Claude agents in the
// lead's run session other than the lead itself. Herds are sorted by name, so a herd keeps its
// camp when a lead's state changes.
export function yardHerds(rows = [], agents = []) {
  return [...rows]
    .sort((a, b) => a.short.localeCompare(b.short))
    .map((r) => {
      const workers = agents
        .filter((a) => a.space === r.session_id && a.address !== r.block)
        .map((a) => ({ address: a.address, mood: a.status === "blocked" ? "blocked" : a.status === "working" ? "working" : "idle" }));
      const need = needsYou(r);
      return {
        run: r.run, short: r.short, block: r.block, need,
        mood: need ? "blocked" : MOOD[r.state] ?? "idle",
        workers,
      };
    });
}

// Herd i of n's camp: the field ({ x0, x1, y0, y1 }, inclusive) split into a grid shaped like
// the pane (cells are counted twice as wide as tall, as terminal cells are), one cell per herd.
// Returns the centre and how far a lead may roam from it.
export function camp(i, n, f) {
  const w = f.x1 - f.x0 + 1, h = f.y1 - f.y0 + 1;
  const across = Math.max(1, Math.min(n, Math.round(Math.sqrt((n * w) / 2 / Math.max(1, h)))));
  const down = Math.ceil(n / across);
  const cw = w / across, ch = h / down;
  return {
    cx: f.x0 + ((i % across) + 0.5) * cw, cy: f.y0 + (Math.floor(i / across) + 0.5) * ch,
    rx: Math.max(3, cw / 2 - 2), ry: Math.max(1, ch / 2 - 1),
  };
}

// Which sprite is at a cell: sprites are { key, x, y, cols, rows } (top-left cell and size).
// Where they overlap, the one whose feet are lowest is drawn in front, so it wins.
export function hitAt(sprites, row, col) {
  let best = null;
  for (const s of sprites) {
    if (row >= s.y && row < s.y + s.rows && col >= s.x && col < s.x + s.cols && (!best || s.y + s.rows > best.y + best.rows)) best = s;
  }
  return best?.key ?? null;
}

// A sprite's size in cells from its size in pixels: about `pxPerRow` source pixels per row,
// and as many columns as keep its shape on cells `aspect` times taller than wide.
export function spriteCells(w, h, pxPerRow, aspect) {
  const rows = Math.max(2, Math.min(9, Math.round(h / pxPerRow)));
  return { rows, cols: Math.max(2, Math.round((rows * aspect * w) / h)) };
}

// Keep a position at the same fraction of the width when the pane is resized.
export function rescale(x, from, to) {
  if (!from || from === to) return x;
  return Math.round((x / from) * to);
}
