// yard-model.js: the workstation's Pokémon yard, as pure functions. Each orchestrator gets a
// fixed lane; its lead and its workers walk inside that lane. No I/O here, so it can be tested.

import { needsYou } from "./workstation-model.js";

const MOOD = { perm: "blocked", ask: "blocked", working: "working", turn: "idle", idle: "idle", gone: "sleep" };

// rows: boardRows() for the leads. agents: listAgents(). Workers are the Claude agents in the
// lead's run session other than the lead itself. Lanes are sorted by name so they never jump
// around when a lead's state changes.
export function yardLanes(rows = [], agents = []) {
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

// Lanes are stacked top to bottom, `height` rows each, starting at row `top` (rows count from
// 1). Which lane a clicked row falls in, or -1 outside every lane.
export function laneAt(row, n, top, height) {
  const i = Math.floor((row - top) / height);
  return row >= top && i < n ? i : -1;
}

// How many lanes of `height` rows fit between row `top` and the last row.
export const lanesThatFit = (rows, top, height) => Math.max(0, Math.floor((rows - top + 1) / height));

// Keep a position at the same fraction of the width when the pane is resized.
export function rescale(x, from, to) {
  if (!from || from === to) return x;
  return Math.round((x / from) * to);
}

// The label under a lane: its name, then what it's doing, fitted to `width` columns.
export function laneLabel(lane, width) {
  const working = lane.workers.filter((w) => w.mood === "working").length;
  const tail = lane.need ? " ! needs you" : working ? ` · ${working} working` : lane.mood === "working" ? " · working" : "";
  const fit = (s, n) => ([...s].length > n ? [...s].slice(0, Math.max(0, n - 1)).join("") + "…" : s);
  if (width <= 0) return { name: "", tail: "" };
  const t = fit(tail, Math.max(0, width - 4));
  return { name: fit(lane.short, Math.max(1, width - [...t].length)), tail: t };
}
