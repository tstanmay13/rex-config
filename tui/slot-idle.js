#!/usr/bin/env node
// slot-idle.js: what the workstation's slot column shows when no orchestrator needs you: that
// nothing does, and which orchestrators are working.
import { listAgents } from "./agents.js";
import { listRuns } from "./runs.js";
import { forYouByRun, reviewByRun } from "./board-model.js";
import { findLeads, boardRows, needsYou } from "./workstation-model.js";

const C = {
  dim: "\x1b[38;2;108;112;134m", sub: "\x1b[38;2;166;173;200m", green: "\x1b[38;2;166;227;161m",
  blue: "\x1b[38;2;137;180;250m", mauve: "\x1b[38;2;203;166;247m", bold: "\x1b[1m", off: "\x1b[0m",
};
const vis = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;
let rows = [];

function draw() {
  const cols = process.stdout.columns || 80, height = process.stdout.rows || 24;
  const working = rows.filter((r) => r.state === "working");
  const review = rows.filter((r) => !needsYou(r) && r.review.length && r.state !== "working");
  const lines = [`${C.green}${C.bold}✓  Nothing needs you${C.off}`, ""];
  if (working.length) lines.push(`${C.sub}${working.length} working:${C.off}`, ...working.map((r) => `${C.green}●${C.off} ${C.sub}${r.short}${C.off}`));
  if (review.length) lines.push("", `${C.sub}in review:${C.off}`, ...review.map((r) => `${C.blue}◷${C.off} ${C.sub}${r.short}${C.off}`));
  if (!working.length && !review.length) lines.push(`${C.dim}No orchestrator is working.${C.off}`);
  const left = Math.max(0, Math.floor((cols - Math.max(...lines.map(vis))) / 2));
  const top = Math.max(0, Math.floor((height - lines.length) / 2));
  process.stdout.write("\x1b[2J\x1b[H" + "\n".repeat(top) + lines.map((l) => " ".repeat(left) + l).join("\n"));
}

async function refresh() {
  try {
    const runs = await listRuns();
    rows = boardRows(findLeads(runs, await listAgents()), forYouByRun(runs), reviewByRun(runs));
  } catch {}
  draw();
}

process.stdout.write("\x1b[?25l");
draw();
process.stdout.on("resize", draw);
refresh();
setInterval(refresh, 10_000);
