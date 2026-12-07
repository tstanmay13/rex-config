#!/usr/bin/env node
// workstation.js: the orchestrator board on the right of the workstation, and the controller
// for the reply slot on the left.
//
//   node tui/workstation.js               run the board (inside the workstation's board pane)
//   node tui/workstation.js --home        send the lead in the slot back to its own session
//   node tui/workstation.js --bring BLOCK put a lead in the slot now
//   node tui/workstation.js --next        put the next lead that needs you in the slot
//   node tui/workstation.js --home-all    send the slot lead and daily home (before closing it)
//   node tui/workstation.js --pin         pin daily again after --home-all
//
// daily (the giga-orch "daily" window) is pinned on the left, beside the slot.
//
// Only orchestrator leads appear: each run names its lead in state.md (orchestrate 0.1.7+,
// "**Rex session:** <label> (<session>) · lead <block>"). Workers never move or show here.
// When a lead needs you (a permission prompt, a question, or a finished turn with something
// listed for you), its own live pane moves into the slot so you can answer it directly; it
// goes home when the next one needs the slot. The slot's origin is kept in workstation.json.

import { readFileSync, writeFileSync, mkdirSync, renameSync, appendFileSync, watch, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawn, execFile } from "node:child_process";
import { stateHome, exec } from "./lib/host.js";
import { listAgents } from "./agents.js";
import { listRuns, ROOTS } from "./runs.js";
import { forYouByRun, reviewByRun } from "./board-model.js";
import { findLeads, boardRows, planSlot, holdLeads, needsYou, promptText, lastReply, ago } from "./workstation-model.js";
import * as R from "./rex-moves.js";

const WS = process.env.REX_WORKSTATION_SESSION || "workstation";
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const NODE = process.execPath;
const STATE = () => join(stateHome(), "workstation.json");
const REQUESTS = () => join(stateHome(), "workstation-requests.jsonl");
const PIDFILE = () => join(stateHome(), "workstation.pid");
const LOG = () => join(stateHome(), "workstation.log");
const POLL_MS = 10_000;
const IDLE_LABEL = "slot-idle";
const DAILY = process.env.REX_DAILY_SESSION || "giga-orch";
const DAILY_WINDOW = process.env.REX_DAILY_WINDOW || "daily";
const DAILY_LABEL = "daily";
const LEFT = 0.74; // daily and the slot share this much of the width, evenly; the board gets the rest
function log(...a) { try { appendFileSync(LOG(), `${new Date().toISOString()} ${a.join(" ")}\n`); } catch {} }

// ---------- state ----------
function load() {
  try { return { slot: null, ...JSON.parse(readFileSync(STATE(), "utf8")) }; } catch { return { slot: null }; }
}
function save(s) {
  mkdirSync(dirname(STATE()), { recursive: true });
  writeFileSync(`${STATE()}.tmp`, JSON.stringify(s, null, 1));
  renameSync(`${STATE()}.tmp`, STATE());
}
function request(obj) { mkdirSync(stateHome(), { recursive: true }); appendFileSync(REQUESTS(), JSON.stringify(obj) + "\n"); }
function takeRequests() {
  try {
    const lines = readFileSync(REQUESTS(), "utf8").split("\n").filter(Boolean);
    rmSync(REQUESTS());
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// ---------- Rex ----------
const wsId = async () => (await R.sessions()).find((s) => s.label === WS)?.session_id ?? null;
async function labelsIn(session, windowId) {
  const r = await R.api("session.list_blocks", {}, session);
  const out = {};
  for (const b of r.blocks ?? []) if (b.window_id === windowId && b.placement === "placed") out[b.block_id] = b.label;
  return out;
}
const idlePane = { block: { flavor: "com.superlogical.terminal.shell", label: IDLE_LABEL, options: { command: [NODE, `${REPO}/tui/slot-idle.js`], cwd: REPO } } };

// Put the lead in the slot: next to the placeholder, which then closes so the lead fills it.
async function fillSlot(ws, block, idle, focus) {
  const origin = await R.pullIn(block, { hostSession: ws, anchor: idle, direction: "horizontal", side: "before", ratio: 0.5 });
  await exec("rex", ["block", "close", "-s", ws, idle]);
  if (focus) await R.api("session.focus_block", { block_id: block }, ws).catch(() => {});
  return origin;
}
// Send the slot's lead home, leaving the placeholder in its place.
async function emptySlot(ws, slot) {
  await R.api("session.new_split", { anchor_id: slot.block, direction: "horizontal", side: "after", ratio: 0.5, focus: false, layout: idlePane }, ws);
  await R.sendHome(slot.block, slot.origin, ws);
}

// daily: the block pinned before, wherever it is now, else the only block of the daily window.
async function findDaily(s) {
  if (s.daily?.block && await R.locate(s.daily.block)) return s.daily.block;
  const d = (await R.sessions()).find((x) => x.label === DAILY);
  if (!d) return null;
  const w = ((await R.view(d.session_id)).windows ?? []).find((x) => x.label === DAILY_WINDOW);
  const blocks = w ? R.windowBlocks(w) : [];
  return blocks.length === 1 ? blocks[0] : null;
}
// Pin daily left of the slot and size the three columns.
async function pinDaily(ws, s, slotBlock, board) {
  const block = await findDaily(s);
  if (!block) return;
  const origin = await R.pullIn(block, { hostSession: ws, anchor: slotBlock, direction: "horizontal", side: "before", ratio: 0.5 });
  await R.api("session.set_block_label", { block_id: block, label: DAILY_LABEL }, ws);
  await R.api("session.resize_pane", { before_block_id: slotBlock, after_block_id: board, direction: "horizontal", ratio: LEFT }, ws)
    .catch((e) => log("resize failed", e.message));
  s.daily = { block, origin };
  log("pinned daily", block);
}

// ---------- the board ----------
const C = { // Catppuccin Mocha
  text: "\x1b[38;2;205;214;244m", sub: "\x1b[38;2;166;173;200m", dim: "\x1b[38;2;108;112;134m",
  red: "\x1b[38;2;243;139;168m", peach: "\x1b[38;2;250;179;135m", yellow: "\x1b[38;2;249;226;175m",
  green: "\x1b[38;2;166;227;161m", blue: "\x1b[38;2;137;180;250m", mauve: "\x1b[38;2;203;166;247m",
  sel: "\x1b[48;2;49;50;68m", bold: "\x1b[1m", ital: "\x1b[3m", off: "\x1b[0m",
};
const ICON = {
  perm: [C.red, "!", "wants permission"], ask: [C.peach, "?", "asking you"], turn: [C.yellow, "⚑", "waiting on you"],
  working: [C.green, "●", "working"], idle: [C.dim, "○", "idle"], gone: [C.dim, "✗", "pane closed"],
  review: [C.blue, "◷", "in review"],
};
// A row's review lines: "#20609 … — Platform, required [U1]" shown as "U1: #20609 …".
const reviewText = (x) => `${x.unit ? `${x.unit}: ` : ""}${x.ask}`;
const vis = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;
const fit = (s, n) => ([...s].length > n ? [...s].slice(0, Math.max(0, n - 1)).join("") + "…" : s);
function wrap(text, n) {
  const out = [];
  for (const para of String(text).split("\n")) {
    const indent = /^\s*/.exec(para)[0].slice(0, 6);
    let line = "";
    for (const word of para.trim().split(/\s+/)) {
      if (line && vis(line) + 1 + vis(word) > n - indent.length) { out.push(indent + line); line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    out.push(indent + line);
  }
  return out.map((l) => fit(l, n));
}

function rowLines(r, ui, cols) {
  const need = needsYou(r);
  // Not waiting on you but on someone else's review: its own tag, never "needs you".
  const inReview = !need && r.review.length > 0 && r.state !== "working";
  const [col, ic, word] = ICON[inReview ? "review" : r.state === "turn" && !r.forYou.length ? "idle" : r.state] ?? ICON.idle;
  const here = ui.slot === r.block ? `${C.mauve}▶ ` : "  ";
  const right = need && r.since ? `${col}${ago(r.since)}` : inReview ? `${C.blue}in review` : `${C.dim}${r.state === "turn" ? "done" : word}`;
  // Fit the plain name, not the coloured string: escape codes would count against the width.
  const lead = `${here}${col}${ic}${C.off} `;
  const name = `${lead}${C.text}${C.bold}${fit(r.short, cols - vis(lead) - vis(right) - 3)}${C.off}`;
  const head = `${name}${" ".repeat(Math.max(1, cols - vis(name) - vis(right) - 1))}${right}${C.off}`;
  const first = r.forYou[0];
  const what = r.state === "perm" || r.state === "ask" ? r.text || word
    : first ? `${first.unit ? `${first.unit}: ` : ""}${first.ask || first.key}${r.forYou.length > 1 ? `  (+${r.forYou.length - 1} more)` : ""}`
    : r.review.length ? reviewText(r.review[0]) + (r.review.length > 1 ? `  (+${r.review.length - 1} more)` : "")
    : r.agent?.title || word;
  const lines = [head, `    ${need ? C.sub : C.dim}${fit(String(what).replace(/\s+/g, " "), cols - 5)}${C.off}`];
  if (!ui.closed.has(r.run)) {
    const ctx = ui.ctx[r.run];
    const w = cols - 8; // 6 columns of indent, plus margin for a leading space kept by wrap()
    const sec = (t) => lines.push(`    ${C.mauve}${t}${C.off}`);
    if (ctx?.recap) { sec("Where it stands"); for (const l of wrap(ctx.recap, w)) lines.push(`      ${C.ital}${C.sub}${l}${C.off}`); }
    if (r.forYou.length) {
      sec("For you");
      for (const x of r.forYou) for (const [i, l] of wrap(`${x.unit ? `${x.unit}: ` : ""}${x.ask || x.key}`, w - 2).entries()) lines.push(`      ${C.yellow}${i ? " " : "⚑"}${C.off} ${C.text}${l}${C.off}`);
    }
    if (r.review.length) {
      sec("Waiting on review");
      for (const x of r.review) for (const [i, l] of wrap(reviewText(x), w - 2).entries()) lines.push(`      ${C.blue}${i ? " " : "◷"}${C.off} ${C.sub}${l}${C.off}`);
    }
    sec("Last message");
    if (!ctx) lines.push(`      ${C.dim}loading…${C.off}`);
    else if (!ctx.lines.length) lines.push(`      ${C.dim}(nothing on screen)${C.off}`);
    else for (const l of ctx.lines.flatMap((x) => wrap(x, w))) lines.push(`      ${C.text}${l}${C.off}`);
    lines.push("");
  }
  return lines;
}

function render(ui) {
  const cols = process.stdout.columns || 60;
  const rows = process.stdout.rows || 20;
  const waiting = ui.rows.filter(needsYou).length;
  const title = `${C.mauve}${C.bold} ORCHESTRATORS${C.off}`;
  const reviewing = ui.rows.filter((r) => !needsYou(r) && r.review.length).length;
  const count = [waiting ? `${C.peach}${waiting} need${waiting === 1 ? "s" : ""} you` : `${C.green}nothing needs you`,
    reviewing ? `${C.blue}${reviewing} in review` : ""].filter(Boolean).join(`${C.dim} · `);
  const out = [`${title}${" ".repeat(Math.max(1, cols - vis(title) - vis(count) - 1))}${count}${C.off}`, `${C.dim}${"─".repeat(cols)}${C.off}`];
  if (!ui.rows.length) out.push(`${C.dim} No orchestrator has recorded its Rex session yet (orchestrate 0.1.7).${C.off}`);
  // Lay out every row, then scroll so the selected row's top is visible.
  const blocks = ui.rows.map((r) => rowLines(r, ui, cols - 1));
  const room = rows - out.length - 1;
  let top = 0;
  for (let i = 0; i < ui.sel; i++) top += blocks[i].length;
  const selLen = blocks[ui.sel]?.length ?? 0;
  const flat = blocks.flatMap((b, i) => b.map((l) => [i, l]));
  // Scroll just enough that the selected row ends on screen; a row taller than the screen
  // shows from its top.
  const from = Math.max(0, Math.min(top, top + selLen - room));
  for (const [i, l] of flat.slice(from, from + room)) out.push(`${i === ui.sel ? C.sel : ""} ${l}`);
  while (out.length < rows - 1) out.push("");
  const note = ui.note ? `${C.yellow}${fit(ui.note, 50)}${C.off}  ` : "";
  out.push(`${note}${C.dim}⏎ answer in the slot · space fold · o open PR · r refresh${C.off}`);
  process.stdout.write("\x1b[H" + out.slice(0, rows).map((l) => l + "\x1b[K" + C.off).join("\n"));
}

// ---------- main loop ----------
async function main() {
  const me = process.env.REX_BLOCK;
  if (!me) { console.error("workstation.js runs inside the workstation's board pane (REX_BLOCK is unset)."); process.exit(1); }
  mkdirSync(stateHome(), { recursive: true });
  writeFileSync(PIDFILE(), String(process.pid));
  const ui = { rows: [], sel: 0, closed: new Set(), ctx: {}, slot: null, note: "" }; // rows start expanded
  let busy = false, again = false;

  async function context(rows) {
    for (const r of rows) {
      if (ui.closed.has(r.run) || !r.agent) continue;
      const c = await exec("rex", ["capture", "-s", r.agent.space, "-b", r.block, "--unwrap"]);
      if (c.code === 0) ui.ctx[r.run] = lastReply(c.stdout, 60);
    }
  }

  async function pass() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const s = load();
      const ws = await wsId();
      if (!ws) { ui.note = `no session named ${WS}`; return; }
      const v = await R.view(ws);
      const win = (v?.windows ?? []).find((w) => w.layers.some((l) => R.blocksIn(l).includes(me)));
      // A failed read must not look like "the slot is empty": skip this pass instead.
      if (!win) { log("workstation view unavailable, skipping pass"); return; }
      const labels = await labelsIn(ws, win.window_id);
      const idle = () => Object.entries(labels).find(([, l]) => l === IDLE_LABEL)?.[0];
      if (s.slot && !labels[s.slot.block]) { log("slot lead left by other means", s.slot.block); s.slot = null; }
      if (!s.noDaily && !Object.values(labels).includes(DAILY_LABEL)) {
        const slotBlock = Object.keys(labels).find((b) => b !== me);
        if (slotBlock) {
          try { await pinDaily(ws, s, slotBlock, me); } catch (e) { ui.note = `daily: ${e.message}`; log("pin daily failed", e.message); }
          Object.assign(labels, await labelsIn(ws, win.window_id));
        }
      }

      const agents = await listAgents();
      const runs = await listRuns();
      const rows = boardRows(findLeads(runs, agents), forYouByRun(runs), reviewByRun(runs));

      s.held = holdLeads(s.held, rows);
      for (const q of takeRequests()) {
        try {
          if (q.pin) s.noDaily = false;
          if (q.next) {
            const next = rows.find((r) => needsYou(r) && r.block !== s.slot?.block && r.agent);
            if (next) q.bring = next.block; else ui.note = "nothing else needs you";
          }
          if (q.homeAll) {
            if (s.slot) { await emptySlot(ws, s.slot); s.slot = null; }
            const d = Object.keys(labels).find((b) => labels[b] === DAILY_LABEL);
            if (d && s.daily?.origin) await R.sendHome(d, s.daily.origin, ws);
            s.noDaily = true;
            log("home-all");
          }
          if (q.home && s.slot) { s.held = holdLeads(s.held, rows, s.slot.block); await emptySlot(ws, s.slot); s.slot = null; }
          if (q.bring && q.bring !== s.slot?.block && q.bring !== me) {
            if (s.slot) { s.held = holdLeads(s.held, rows, s.slot.block); await emptySlot(ws, s.slot); s.slot = null; Object.assign(labels, await labelsIn(ws, win.window_id)); }
            const at = idle();
            if (!at) throw new Error("no slot placeholder; press Cmd-Shift-H to repair");
            s.slot = { block: q.bring, origin: await fillSlot(ws, q.bring, at, true), manual: true };
            log("bring", q.bring);
          } else if (q.bring && q.bring === s.slot?.block) await R.api("session.focus_block", { block_id: q.bring }, ws);
        } catch (e) { ui.note = e.message; log("request failed", e.message); }
      }

      let typing = false;
      if (s.slot) {
        const c = await exec("rex", ["capture", "-s", ws, "-b", s.slot.block]);
        typing = c.code === 0 && promptText(c.stdout) !== "";
      }
      const plan = planSlot({ slot: s.slot, rows, typing, held: s.held });
      if (plan.send || plan.pull) {
        log("slot", "send", plan.send ?? "-", "pull", plan.pull ?? "-");
        if (plan.send && s.slot) { await emptySlot(ws, s.slot); s.slot = null; Object.assign(labels, await labelsIn(ws, win.window_id)); }
        if (plan.pull) {
          const fresh = await labelsIn(ws, win.window_id);
          const at = Object.entries(fresh).find(([, l]) => l === IDLE_LABEL)?.[0];
          if (at) s.slot = { block: plan.pull, origin: await fillSlot(ws, plan.pull, at, true) };
          else ui.note = "no slot placeholder; press Cmd-Shift-H to repair";
        }
      } else if (s.slot) s.slot = { ...s.slot, leftAt: plan.slot?.leftAt };
      save(s);

      ui.slot = s.slot?.block ?? null;
      const prev = ui.rows[ui.sel]?.run;
      ui.rows = rows;
      const i = rows.findIndex((r) => r.run === prev);
      ui.sel = i >= 0 ? i : Math.min(ui.sel, Math.max(0, rows.length - 1));
      await context(rows);
    } catch (e) {
      ui.note = String(e.message ?? e);
      log("pass failed:", e.stack ?? e);
    } finally {
      busy = false;
      render(ui);
      if (again) { again = false; setTimeout(pass, 200); }
    }
  }

  process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
  const restore = () => process.stdout.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on("data", (d) => {
    const k = d.toString();
    const row = ui.rows[ui.sel];
    ui.note = "";
    if (k === "\x03" || k === "q") { restore(); rmSync(PIDFILE(), { force: true }); process.exit(0); }
    if (k === "j" || k === "\x1b[B") ui.sel = Math.min(ui.sel + 1, ui.rows.length - 1);
    else if (k === "k" || k === "\x1b[A") ui.sel = Math.max(ui.sel - 1, 0);
    else if (k === "r") pass();
    else if (row && (k === " " || k === "\x1b[C" || k === "\x1b[D")) {
      if (!ui.closed.has(row.run) && k !== "\x1b[C") ui.closed.add(row.run);
      else { ui.closed.delete(row.run); pass(); }
    } else if (row && k === "\r") {
      if (row.agent) { request({ bring: row.block }); pass(); } else ui.note = "that lead's pane is closed";
    } else if (row && k === "o") {
      const x = [...row.forYou, ...row.review].find((f) => f.url || f.pr);
      if (x) execFile("open", [x.url ?? `https://github.com/search?q=${x.pr}&type=pullrequests`]);
      else ui.note = "no PR listed for you on this run";
    }
    render(ui);
  });
  process.stdout.on("resize", () => render(ui));

  let debounce;
  const soon = () => { clearTimeout(debounce); debounce = setTimeout(pass, 400); };
  const startEvents = () => {
    const ev = spawn("rex", ["events", "--all", "--json"], { stdio: ["ignore", "pipe", "ignore"] });
    ev.stdout.on("data", (b) => { if (/program_status|window_closed|block_closed/.test(String(b))) soon(); });
    ev.on("exit", () => setTimeout(startEvents, 2000));
  };
  startEvents();
  for (const root of ROOTS()) { try { watch(root, { recursive: true }, soon); } catch {} }
  watch(stateHome(), (_, f) => { if (f === "workstation-requests.jsonl") soon(); });
  setInterval(pass, POLL_MS);
  setInterval(() => render(ui), 30_000);
  await pass();
}

// ---------- CLI ----------
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
if (argv.includes("--home")) request({ home: true });
else if (argv.includes("--home-all")) request({ homeAll: true });
else if (argv.includes("--next")) request({ next: true });
else if (argv.includes("--pin")) request({ pin: true });
else if (flag("--bring")) request({ bring: flag("--bring") });
else await main();
