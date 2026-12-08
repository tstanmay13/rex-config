#!/usr/bin/env node
// slot-idle.js: what the workstation's slot column shows when no orchestrator needs you: that
// nothing does, how many agents are running, and each orchestrator with its workers.
import { listAgents } from "./agents.js";
import { loadPunted } from "./lib/punted.js";
import { listRuns } from "./runs.js";
import { forYouByRun, reviewByRun } from "./board-model.js";
import { findLeads, boardRows, needsYou } from "./workstation-model.js";

const C = {
  text: "\x1b[38;2;205;214;244m", peach: "\x1b[38;2;250;179;135m",
  dim: "\x1b[38;2;108;112;134m", sub: "\x1b[38;2;166;173;200m", green: "\x1b[38;2;166;227;161m",
  blue: "\x1b[38;2;137;180;250m", mauve: "\x1b[38;2;203;166;247m", bold: "\x1b[1m", off: "\x1b[0m",
};
const vis = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;
let rows = [], agents = [];

// A run's workers and verifiers: the Claude agents in its session other than the lead, by
// their window label (u3, verifier, ...).
const workersOf = (r) => agents.filter((a) => a.space === r.session_id && a.address !== r.block);
const dot = (status) => status === "working" ? `${C.green}●` : status === "blocked" ? `${C.peach}!` : `${C.dim}○`;

function draw() {
  const cols = process.stdout.columns || 80, height = process.stdout.rows || 24;
  const crew = rows.flatMap((r) => [{ status: r.state === "working" ? "working" : "idle" }, ...workersOf(r)]);
  const busy = crew.filter((a) => a.status === "working").length;
  const lines = [`${C.green}${C.bold}✓  Nothing needs you${C.off}`, "",
    `${C.sub}${crew.length} agents running · ${C.green}${busy} working${C.off}`, ""];
  for (const r of rows) {
    const inReview = !needsYou(r) && r.review.length && r.state !== "working";
    const icon = r.state === "working" ? `${C.green}●` : inReview ? `${C.blue}◷` : `${C.dim}○`;
    const ws = workersOf(r);
    const tag = r.punted ? `${C.dim}  ⏸ punted` : inReview ? `${C.blue}  in review` : "";
    lines.push(`${icon}${C.off} ${r.punted ? C.dim : C.text}${r.short}${C.off}${tag}${C.off}`);
    if (ws.length) {
      // Wrap the workers onto as many lines as the width needs.
      let line = "   ";
      for (const w of ws.sort((x, y) => String(x.tab_name).localeCompare(String(y.tab_name)))) {
        const item = `${dot(w.status)}${C.off} ${C.sub}${w.tab_name || "worker"}${C.off}  `;
        if (vis(line) + vis(item) > cols - 4) { lines.push(line); line = "   "; }
        line += item;
      }
      lines.push(line);
    }
  }
  if (!rows.length) lines.push(`${C.dim}No orchestrator is running.${C.off}`);
  const left = Math.max(0, Math.floor((cols - Math.max(...lines.map(vis))) / 2));
  const top = Math.max(0, Math.floor((height - lines.length) / 2));
  process.stdout.write("\x1b[2J\x1b[H" + "\n".repeat(top) + lines.map((l) => " ".repeat(left) + l).join("\n"));
}

async function refresh() {
  try {
    const runs = await listRuns();
    agents = await listAgents();
    rows = boardRows(findLeads(runs, agents), forYouByRun(runs), reviewByRun(runs), loadPunted(runs));
  } catch {}
  draw();
}

process.stdout.write("\x1b[?25l");
draw();
process.stdout.on("resize", draw);
refresh();
setInterval(refresh, 5_000);
