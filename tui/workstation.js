#!/usr/bin/env node
// workstation.js: the orchestrator board on the right of the workstation, and the controller
// for the reply slot on the left.
//
//   node tui/workstation.js               run the board (inside the workstation's board pane)
//   node tui/workstation.js --home [BLOCK] send a lead in the slot column (default the top one) home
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
import { loadPunted, togglePunt } from "./lib/punted.js";
import { join, dirname } from "node:path";
import { spawn, execFile } from "node:child_process";
import { stateHome, exec } from "./lib/host.js";
import { listAgents } from "./agents.js";
import { listRuns, ROOTS } from "./runs.js";
import { forYouByRun, reviewByRun } from "./board-model.js";
import { tables } from "./lib/state.js";
import { mergeVerdict, promotions } from "./lib/merge.js";
import { findLeads, boardRows, stateLag, planSlots, holdLeads, prLists, prSections, MAX_SLOTS, needsYou, promptText, turnRunning, lastReply, ago } from "./workstation-model.js";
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
const PULSE_LABEL = "pulse"; // what is going on (tui/pulse.js), under the board
const OLD_YARD_LABEL = "yard"; // the old pane pulse replaced: closed if still open
const PULSE_SHARE = 0.55; // of the board column's height
const DAILY = process.env.REX_DAILY_SESSION || "giga-orch";
const DAILY_WINDOW = process.env.REX_DAILY_WINDOW || "daily";
const DAILY_LABEL = "daily";
const LEFT = 0.78; // daily and the slot share this much of the width, evenly; the board gets the rest
const THIN = 9; // the collapsed board's width in columns
// REX_BOARD_MODE=overview: the board is an optional tab beside the pad (tui/pad.js) and never
// moves a pane. Enter on a lead goes to its session instead of pulling it into a slot.
const OVERVIEW = process.env.REX_BOARD_MODE === "overview";
function log(...a) { try { appendFileSync(LOG(), `${new Date().toISOString()} ${a.join(" ")}\n`); } catch {} }

// ---------- state ----------
function load() {
  try {
    const d = JSON.parse(readFileSync(STATE(), "utf8"));
    const slots = d.slots ?? (d.slot ? [d.slot] : []); // before the column held several leads
    delete d.slot;
    return { ...d, slots };
  } catch { return { slots: [] }; }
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
const pulsePane = { block: { flavor: "com.superlogical.terminal.shell", label: PULSE_LABEL,
  options: { command: ["/bin/sh", "-c", 'until "$0" "$1"; do sleep 2; done', NODE, `${REPO}/tui/pulse.js`], cwd: REPO } } };
// The placeholder restarts itself if its process dies, like the board, so its pane never closes.
const idlePane = { block: { flavor: "com.superlogical.terminal.shell", label: IDLE_LABEL,
  options: { command: ["/bin/sh", "-c", 'until "$0" "$1"; do sleep 2; done', NODE, `${REPO}/tui/slot-idle.js`], cwd: REPO } } };

// The slot column: the leads that need you, stacked top to bottom, or the placeholder when
// there are none. A lead joins in place of the placeholder, or below the last lead.
// `home`: the lead's run session from state.md. It is where the lead belongs, whatever session
// it happened to be found in (a move interrupted earlier can leave it in the workstation).
async function addToSlots(ws, s, block, labels, focus, home) {
  let idle = Object.keys(labels).find((b) => labels[b] === IDLE_LABEL);
  const last = s.slots.at(-1)?.block;
  const board = Object.keys(labels).find((b) => labels[b] === "board");
  if (!last && !idle && board) {
    // The column is empty and its placeholder is gone (its pane was closed): put it back first.
    await R.api("session.new_split", { anchor_id: board, direction: "horizontal", side: "before", ratio: 0.62, focus: false, layout: idlePane }, ws);
    const blocks = (await R.api("session.list_blocks", {}, ws)).blocks ?? [];
    idle = blocks.find((b) => b.label === IDLE_LABEL && b.placement === "placed")?.block_id;
    if (!idle) throw new Error("could not restore the slot placeholder; press Cmd-Shift-H to repair");
    log("placeholder restored", idle);
  }
  let origin;
  if (last) origin = await R.pullIn(block, { hostSession: ws, anchor: last, direction: "vertical", side: "after", ratio: 0.5 });
  else if (idle) {
    origin = await R.pullIn(block, { hostSession: ws, anchor: idle, direction: "horizontal", side: "before", ratio: 0.5 });
    await exec("rex", ["block", "close", "-s", ws, idle]);
  } else throw new Error("no slot placeholder; press Cmd-Shift-H to repair");
  if (home && origin.session_id !== home) origin = { ...origin, session_id: home, before: null };
  s.slots.push({ block, origin });
  await evenSlots(ws, s.slots);
  if (focus) await R.api("session.focus_block", { block_id: block }, ws).catch(() => {});
  return s.slots.at(-1);
}
// Send one lead home. The last one out leaves the placeholder in its place.
async function removeFromSlots(ws, s, block) {
  const slot = s.slots.find((x) => x.block === block);
  if (!slot) return;
  if (s.slots.length === 1) {
    await R.api("session.new_split", { anchor_id: block, direction: "horizontal", side: "after", ratio: 0.5, focus: false, layout: idlePane }, ws);
  }
  await R.sendHome(block, slot.origin, ws);
  s.slots = s.slots.filter((x) => x !== slot);
  await evenSlots(ws, s.slots);
}
// Give every lead in the column the same height.
async function evenSlots(ws, slots) {
  for (let i = 0; i < slots.length - 1; i++) {
    await R.api("session.resize_pane", { before_block_id: slots[i].block, after_block_id: slots[i + 1].block, direction: "vertical", ratio: 1 / (slots.length - i) }, ws)
      .catch((e) => log("even failed", e.message));
  }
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
  await R.api("session.resize_pane", { before_block_id: slotBlock, after_block_id: board, direction: "horizontal", ratio: s.boardRatio ?? LEFT }, ws)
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
  punted: [C.dim, "⏸", "punted"],
};
// A row's review lines: "#20609 … — Platform, required [U1]" shown as "U1: #20609 …".
const reviewText = (x) => `${x.unit ? `${x.unit}: ` : ""}${x.ask}`;
// Visible width: colour codes and OSC 8 link wrappers take no columns.
const vis = (s) => [...s.replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\/g, "")].length;
// A clickable link (OSC 8), for terminals that support it; plain text elsewhere.
const link = (url, text) => (url ? `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\` : text);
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
  const [col, ic, word] = ICON[r.punted ? "punted" : inReview ? "review" : r.state === "turn" && !r.forYou.length ? "idle" : r.state] ?? ICON.idle;
  const here = ui.inSlots.has(r.block) ? `${C.mauve}▶ ` : "  ";
  // Punted: say so, and whether something is waiting behind it (it won't come in by itself).
  const behind = r.state === "perm" || r.state === "ask" ? "asking" : r.forYou.length ? `${r.forYou.length} for you` : "";
  // A PR the run calls "in review" that GitHub lets you merge says so (see prSections).
  const mergeable = inReview && r.review.some((x) => ["merge", "checks"].includes(ui.verdicts?.[x.pr]?.state));
  const right = r.punted ? `${C.dim}punted${behind ? ` · ${behind}` : ""}` : need && r.since ? `${col}${ago(r.since)}` : mergeable ? `${C.green}you can merge` : inReview ? `${C.blue}in review` : `${C.dim}${r.state === "turn" ? "done" : word}`;
  // Fit the plain name, not the coloured string: escape codes would count against the width.
  // The run's progress, "5/15" units merged, before the state word: green once all are in.
  const pg = r.progress;
  const prog = pg ? `${pg.done === pg.total ? C.green : C.sub}${pg.done}/${pg.total}${C.off}  ` : "";
  // Its pane has moved on but state.md hasn't: what the board shows may be out of date.
  const lag = stateLag(r);
  const stale = lag ? `${C.peach}⚠ state ${ago(r.stateAt)}${C.off}  ` : "";
  const lead = `${here}${col}${ic}${C.off} `;
  const name = `${lead}${r.punted ? C.dim : `${C.text}${C.bold}`}${fit(r.short, cols - vis(lead) - vis(stale) - vis(prog) - vis(right) - 3)}${C.off}`;
  const head = `${name}${" ".repeat(Math.max(1, cols - vis(name) - vis(stale) - vis(prog) - vis(right) - 1))}${stale}${prog}${right}${C.off}`;
  const lines = [head];
  // Folded (the default): just that line. Space opens what it waits on and its last message.
  if (!ui.open.has(r.run)) return lines;
  const ctx = ui.ctx[r.run];
  const w = cols - 8; // 6 columns of indent, plus margin for a leading space kept by wrap()
  if (r.state === "perm" || r.state === "ask") for (const l of wrap(r.text || word, w)) lines.push(`      ${C.peach}${l}${C.off}`);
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
  const last = ctx?.lines.flatMap((x) => wrap(x, w)) ?? [];
  if (!ctx) lines.push(`      ${C.dim}loading…${C.off}`);
  else if (!last.length) lines.push(`      ${C.dim}(nothing on screen)${C.off}`);
  else for (const l of last.slice(-14)) lines.push(`      ${C.text}${l}${C.off}`);
  lines.push("");
  return lines;
}

// One PR line: "#21539  CLI Docker image          cli-signing-brew".
function prLine(x, cols) {
  if (x.promo) return promoLine(x, cols);
  const num = `${x.kind === "ready" ? C.yellow : C.blue}${link(x.url, `#${x.pr}`)}${C.off}`;
  const v = x.verdict;
  // GitHub's verdict (tui/lib/merge.js): green when you can merge, else what it waits on.
  const why = !v ? "" : v.state === "merge" ? `${C.green}you can merge` : v.state === "checks" ? `${C.yellow}checks running` : `${C.peach}${fit(v.why, 34)}`;
  const tag = x.notRequested ? `${C.peach}not requested ` : "";
  // A narrow board keeps the PR's title and the verdict, and drops the lead's name.
  const right = `${tag}${why}${C.dim}${cols >= 90 ? ` ${x.short}` : ""}`;
  const room = cols - vis(num) - vis(right) - 6;
  const what = `${C.text}${fit(x.what || x.unit, Math.max(4, room))}${C.off}`;
  const left = `  ${num}  ${what}`;
  return `${left}${" ".repeat(Math.max(1, cols - vis(left) - vis(right) - 1))}${right}${C.off}`;
}

// One promotion line: "#123  api, worker            approved by sam". Approved is
// green but never "you can merge": check who approved before you merge it.
function promoLine(x, cols) {
  const num = `${C.mauve}${link(x.url, `#${x.pr}`)}${C.off}`;
  const right = x.state === "approved" ? `${C.green}approved by ${fit(x.approvedBy.join(", "), 24)}`
    : x.state === "draft" ? `${C.dim}draft${x.after ? ` · after #${x.after}` : ""}` : `${C.peach}no approval yet`;
  const room = cols - vis(num) - vis(right) - 6;
  const left = `  ${num}  ${x.state === "draft" ? C.dim : C.text}${fit(x.what, Math.max(4, room))}${C.off}`;
  return `${left}${" ".repeat(Math.max(1, cols - vis(left) - vis(right) - 1))}${right}${C.off}`;
}

// Open promotions across the runs' repos, each marked so prLine draws it as one.
const promoList = (ui) => Object.values(ui.promos).flat().map((x) => ({ ...x, promo: true }));

// A PR's GitHub page: its run's repository comes from the lead's or a worktree's origin remote.
const prUrl = (ui, run, pr) => (ui.repos[run] && pr ? `https://github.com/${ui.repos[run]}/pull/${pr}` : null);
async function repoOf(dirs) {
  for (const d of dirs) {
    if (!d) continue;
    const r = await exec("git", ["-C", d, "remote", "get-url", "origin"]);
    const m = r.code === 0 && /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(r.stdout);
    if (m) return m[1];
  }
  return null;
}

// What the board lists, in order, each selectable: the leads, then the PRs.
function boardItems(ui) {
  const promos = promoList(ui);
  const prs = prSections(prLists(ui.rows), ui.verdicts, new Set(promos.map((x) => x.pr)));
  for (const x of [...prs.mine, ...prs.blocked]) x.url ??= prUrl(ui, x.run, x.pr);
  return [
    ...ui.rows.map((r) => ({ key: `lead:${r.run}`, lead: r })),
    ...prs.mine.map((x) => ({ key: `pr:${x.pr}`, pr: x, head: "PRS YOU CAN MERGE", col: C.yellow })),
    ...prs.blocked.map((x) => ({ key: `pr:${x.pr}`, pr: x, head: "PRS BLOCKED", col: C.blue })),
    ...promos.map((x) => ({ key: `promo:${x.pr}`, pr: x, head: "PENDING PROMOTIONS", col: C.mauve })),
  ];
}

// Collapsed: a strip a few columns wide with the counts. Cmd-Shift-B or c opens it again.
function renderThin(ui, cols, rows) {
  ui.lineMap = [];
  const promos = promoList(ui);
  const prs = prSections(prLists(ui.rows), ui.verdicts, new Set(promos.map((x) => x.pr)));
  const n = ui.rows.filter(needsYou).length;
  const out = ["", n ? `${C.peach}${C.bold} ⚑ ${n}` : `${C.green} ✓`, ""];
  if (prs.mine.length) out.push(`${C.yellow} ⇡ ${prs.mine.length}`);
  if (prs.blocked.length) out.push(`${C.blue} ◷ ${prs.blocked.length}`);
  if (promos.length) out.push(`${C.mauve} ▲ ${promos.length}`);
  while (out.length < rows - 1) out.push("");
  out.push(`${C.dim} ⌘⇧B`);
  process.stdout.write("\x1b[H" + out.slice(0, rows).map((l) => fit(l, cols + 20) + "\x1b[K" + C.off).join("\n"));
}

// The selected lead's run session, for Cmd-Shift-G (workstation.lua asks with --selected).
const SELECTED = () => join(stateHome(), "workstation-selected");
let lastSelected = null;
function rememberSelected(ui) {
  const it = boardItems(ui)[ui.sel];
  const r = it?.lead ?? ui.rows.find((x) => x.run === it?.pr?.run);
  const id = r?.session_id ?? "";
  if (id !== lastSelected) { lastSelected = id; try { writeFileSync(SELECTED(), id); } catch {} }
}

function render(ui) {
  rememberSelected(ui);
  const cols = process.stdout.columns || 60;
  const rows = process.stdout.rows || 20;
  if (ui.collapsed || cols < 24) return renderThin(ui, cols, rows);
  const waiting = ui.rows.filter(needsYou).length;
  const title = `${C.mauve}${C.bold} ORCHESTRATORS${C.off}`;
  const count = waiting ? `${C.peach}${waiting} need${waiting === 1 ? "s" : ""} you` : `${C.green}nothing needs you`;
  const out = [`${title}${" ".repeat(Math.max(1, cols - vis(title) - vis(count) - 1))}${count}${C.off}`, `${C.dim}${"─".repeat(cols)}${C.off}`];
  if (!ui.rows.length) out.push(`${C.dim} No orchestrator has recorded its Rex session yet (orchestrate 0.1.7).${C.off}`);
  // Lay out every item, with a heading before each PR list, then scroll so the selected
  // item's top is visible.
  const items = boardItems(ui);
  const blocks = [];
  let last = null;
  for (const [i, it] of items.entries()) {
    if (it.head && it.head !== last) blocks.push([null, ["", ` ${it.col}${C.bold}${it.head}${C.off}`]]);
    last = it.head ?? last;
    blocks.push([i, it.lead ? rowLines(it.lead, ui, cols - 1) : [prLine(it.pr, cols - 1)]]);
  }
  const flat = blocks.flatMap(([i, ls]) => ls.map((l) => [i, l]));
  const room = rows - out.length - 1;
  const top = flat.findIndex(([i]) => i === ui.sel);
  const selLen = flat.filter(([i]) => i === ui.sel).length;
  // Scroll just enough that the selected item ends on screen; one taller than the screen
  // shows from its top.
  const from = Math.max(0, Math.min(Math.max(0, top), top + selLen - room));
  // Which item each screen row shows, for mouse clicks (screen rows count from 1).
  ui.lineMap = [];
  for (const [i, l] of flat.slice(from, from + room)) { out.push(`${i === ui.sel ? C.sel : ""} ${l}`); ui.lineMap[out.length] = i; }
  while (out.length < rows - 1) out.push("");
  const note = ui.note ? `${C.yellow}${fit(ui.note, 50)}${C.off}  ` : "";
  out.push(`${note}${C.dim}${cols >= 50 ? "double-click or ⏎ bring / open PR · space details · p punt · c collapse" : "2×click open · ␣ details · p punt"}${C.off}`);
  process.stdout.write("\x1b[H" + out.slice(0, rows).map((l) => l + "\x1b[K" + C.off).join("\n"));
}

// Ask GitHub, in the background, whether each listed PR is yours to merge; redraw when an
// answer changes. lib/merge.js caches, so this is cheap to call on every pass.
function askGitHub(ui) {
  for (const repo of new Set(Object.values(ui.repos).filter(Boolean))) {
    promotions(repo).then((list) => {
      if (JSON.stringify(list) === JSON.stringify(ui.promos[repo] ?? [])) return;
      ui.promos[repo] = list;
      log("promotions", repo, list.length);
      render(ui);
    }).catch((e) => log("promotions failed:", repo, e?.message ?? e));
  }
  const prs = prLists(ui.rows);
  for (const x of [...prs.ready, ...prs.review]) {
    mergeVerdict(ui.repos[x.run], x.pr).then((v) => {
      if (!v || JSON.stringify(v) === JSON.stringify(ui.verdicts[x.pr])) return;
      ui.verdicts[x.pr] = v;
      render(ui);
    }).catch(() => {});
  }
}

// Switch the Mac app to a session. Needs Remote Control on in the app's settings; false if not.
async function goSession(id) {
  if (!id) return false;
  const r = await exec("rex", ["client", "ls", "--json"]);
  const app = r.code === 0 ? (JSON.parse(r.stdout).clients ?? []).find((c) => c.info?.kind === "app" && c.connection_state === "connected") : null;
  if (!app) return false;
  return (await exec("rex", ["-C", app.client_id, "do", "session.select", `session_id=${id}`])).code === 0;
}

// ---------- main loop ----------
// An uncaught error ends the board (its pane's loop restarts it); log why first, since the
// pane's own output is gone once the restarted board redraws.
for (const ev of ["uncaughtException", "unhandledRejection"]) {
  process.on(ev, (e) => { try { log(`${ev}:`, e?.stack ?? e); } catch {} process.exit(1); });
}

async function main() {
  const me = process.env.REX_BLOCK;
  if (!me) { console.error("workstation.js runs inside the workstation's board pane (REX_BLOCK is unset)."); process.exit(1); }
  mkdirSync(stateHome(), { recursive: true });
  writeFileSync(PIDFILE(), String(process.pid));
  const ui = { rows: [], sel: 0, open: new Set(), ctx: {}, inSlots: new Set(), note: "", collapsed: !!load().collapsed, repos: {}, verdicts: {}, promos: {}, runs: [] };
  let turn = 0; // Cmd-Shift-J rotates through the leads already in the column
  let busy = false, again = false;

  async function context(rows) {
    for (const r of rows) {
      if (!r.agent || !ui.open.has(r.run)) continue; // only open rows show their last message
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
      const agents = await listAgents();
      const runs = await listRuns();
      ui.runs = runs;
      const rows0 = boardRows(findLeads(runs, agents), forYouByRun(runs), reviewByRun(runs), loadPunted(runs));
      const rows = rows0;
      if (!OVERVIEW) {
      const idle = () => Object.entries(labels).find(([, l]) => l === IDLE_LABEL)?.[0];
      // Safety net: a move interrupted part way can leave a lead in a spare workstation window,
      // or a temporary pane behind. Send such leads to their run session and close our temporary
      // panes. Anything else in another window (say, one daily opened) is left alone.
      const homeOf = (b) => rows0.find((r) => r.block === b)?.session_id;
      const allLabels = Object.fromEntries(((await R.api("session.list_blocks", {}, ws)).blocks ?? []).map((b) => [b.block_id, b.label]));
      for (const w of v.windows ?? []) {
        if (w.window_id === win.window_id) continue;
        const bs = R.windowBlocks(w);
        const lead = bs.find((b) => homeOf(b));
        try {
          if (lead && bs.length === 1) {
            const row = rows0.find((r) => r.block === lead);
            const all = await R.sessions();
            if (!all.length) throw new Error("couldn't list sessions"); // never take a failed read for "gone"
            const live = all.some((x) => x.session_id === row.session_id);
            if (live) { await R.api("session.transfer_window", { window_id: w.window_id, to_session_id: row.session_id, focus: false }, ws); log("stray lead sent home", lead); }
            else {
              // Its run session closed when the lead (its last window) moved out: make a new one
              // with the run's name, and record it in state.md so the next move finds it.
              const id = await R.newHome(row.short, w.window_id, ws);
              const run = runs.find((x) => x.run === row.run);
              if (run?.path) writeFileSync(run.path, readFileSync(run.path, "utf8").replace(row.session_id, id));
              log("stray lead's session was gone; made", id, "for", row.run);
            }
          }
          else if (!lead) for (const b of bs) if (allLabels[b] === "move-temp") { await exec("rex", ["block", "close", "-s", ws, b]); log("stray temp pane closed", b); }
        } catch (e) { log("stray cleanup failed", e.message); }
      }
      for (const x of s.slots) if (!labels[x.block]) log("slot lead left by other means", x.block);
      s.slots = s.slots.filter((x) => labels[x.block]);
      if (!s.noDaily && !Object.values(labels).includes(DAILY_LABEL)) {
        const slotBlock = Object.keys(labels).find((b) => b !== me && ![PULSE_LABEL, OLD_YARD_LABEL].includes(labels[b]));
        if (slotBlock) {
          try { await pinDaily(ws, s, slotBlock, me); } catch (e) { ui.note = `daily: ${e.message}`; log("pin daily failed", e.message); }
          Object.assign(labels, await labelsIn(ws, win.window_id));
        }
      }

      // An empty slot column always shows the placeholder; if its pane was closed, put it back
      // beside daily.
      const dailyBlock = Object.keys(labels).find((b) => labels[b] === DAILY_LABEL);
      if (!s.slots.length && !idle() && dailyBlock) {
        try {
          await R.api("session.new_split", { anchor_id: dailyBlock, direction: "horizontal", side: "after", ratio: 0.5, focus: false, layout: idlePane }, ws);
          Object.assign(labels, await labelsIn(ws, win.window_id));
          log("placeholder restored beside daily");
        } catch (e) { log("placeholder restore failed", e.message); }
      }

      // Pulse sits under the board, in the same column. It restarts itself like the board. It
      // replaced the old yard pane: a yard pane still open from before is closed.
      for (const [b, l] of Object.entries(labels)) {
        if (l !== OLD_YARD_LABEL) continue;
        await exec("rex", ["block", "close", "-s", ws, b]).catch(() => {});
        delete labels[b];
        log("old yard closed", b);
      }
      if (!s.noYard && !Object.values(labels).includes(PULSE_LABEL)) {
        try {
          await R.api("session.new_split", { anchor_id: me, direction: "vertical", side: "after", ratio: 1 - PULSE_SHARE, focus: false, layout: pulsePane }, ws);
          Object.assign(labels, await labelsIn(ws, win.window_id));
          const pulse = Object.keys(labels).find((b) => labels[b] === PULSE_LABEL);
          if (pulse) await R.api("session.resize_pane", { before_block_id: me, after_block_id: pulse, direction: "vertical", ratio: 1 - PULSE_SHARE }, ws).catch(() => {});
          log("pulse opened", pulse);
        } catch (e) { log("pulse failed", e.message); }
      }

      s.held = holdLeads(s.held, rows);
      const fresh = async () => Object.assign(labels, await labelsIn(ws, win.window_id));
      const inCol = (b) => s.slots.some((x) => x.block === b);
      for (const q of takeRequests()) {
        try {
          if (q.pin) s.noDaily = false;
          if (q.toggleBoard) {
            // The board's column: LEFT of the width goes to daily and the slot, or all but
            // THIN columns when collapsed. Estimate the window's width from the board's own.
            const cols = process.stdout.columns || 60;
            const total = cols / (1 - (s.boardRatio ?? LEFT));
            s.collapsed = !s.collapsed;
            s.boardRatio = s.collapsed ? Math.min(0.97, 1 - THIN / total) : LEFT;
            const left = Object.keys(labels).find((b) => b !== me && ![PULSE_LABEL, OLD_YARD_LABEL].includes(labels[b]));
            if (left) await R.api("session.resize_pane", { before_block_id: left, after_block_id: me, direction: "horizontal", ratio: s.boardRatio }, ws);
            if (!s.collapsed) await R.api("session.focus_block", { block_id: me }, ws).catch(() => {});
            ui.collapsed = s.collapsed;
            log(s.collapsed ? "board collapsed" : "board expanded");
          }
          if (q.next) {
            const next = rows.find((r) => needsYou(r) && r.agent && !inCol(r.block));
            const here = rows.filter((r) => needsYou(r) && inCol(r.block));
            if (next) q.bring = next.block;
            else if (here.length) q.bring = here[turn++ % here.length].block;
            else ui.note = "nothing needs you";
          }
          if (q.homeAll) {
            for (const x of [...s.slots]) await removeFromSlots(ws, s, x.block);
            await fresh();
            const d = Object.keys(labels).find((b) => labels[b] === DAILY_LABEL);
            if (d && s.daily?.origin) await R.sendHome(d, s.daily.origin, ws);
            s.noDaily = true;
            log("home-all");
          }
          if (q.home) {
            const b = q.block && inCol(q.block) ? q.block : s.slots[0]?.block;
            if (b) { s.held = holdLeads(s.held, rows, b); await removeFromSlots(ws, s, b); log("home", b); }
          }
          if (q.bring && q.bring !== me) {
            if (inCol(q.bring)) await R.api("session.focus_block", { block_id: q.bring }, ws);
            else {
              // Full column: the lead that has waited longest for nothing makes room.
              if (s.slots.length >= MAX_SLOTS) {
                const out = s.slots.find((x) => !rows.some((r) => r.block === x.block && needsYou(r))) ?? s.slots[0];
                s.held = holdLeads(s.held, rows, out.block);
                await removeFromSlots(ws, s, out.block);
              }
              await fresh();
              (await addToSlots(ws, s, q.bring, labels, true, homeOf(q.bring))).manual = true;
              log("bring", q.bring);
            }
          }
        } catch (e) { ui.note = e.message; log("request failed", e.message); }
      }

      const typing = {}, focused = {}, busy = {};
      for (const x of s.slots) {
        const c = await exec("rex", ["capture", "-s", ws, "-b", x.block]);
        typing[x.block] = c.code === 0 && promptText(c.stdout) !== "";
        focused[x.block] = win.focused_block_id === x.block;
        if (c.code === 0) busy[x.block] = turnRunning(c.stdout);
      }
      const plan = planSlots({ slots: s.slots, rows, typing, focused, busy, held: s.held });
      if (plan.send.length || plan.pull.length) log("slots", "send", plan.send.join(",") || "-", "pull", plan.pull.join(",") || "-");
      for (const b of plan.send) await removeFromSlots(ws, s, b);
      s.slots = s.slots.map((x) => { const p = plan.slots.find((y) => y.block === x.block); return p ? { ...p, origin: x.origin } : x; });
      for (const b of plan.pull) {
        await fresh();
        try { await addToSlots(ws, s, b, labels, false, homeOf(b)); } catch (e) { ui.note = e.message; log("pull failed", e.message); }
      }
      save(s);
      } // !OVERVIEW

      ui.inSlots = new Set(s.slots.map((x) => x.block));
      const prev = boardItems(ui)[ui.sel]?.key;
      ui.rows = rows;
      const items = boardItems(ui);
      const i = items.findIndex((x) => x.key === prev);
      ui.sel = i >= 0 ? i : Math.min(ui.sel, Math.max(0, items.length - 1));
      for (const r of rows) {
        if (r.run in ui.repos) continue;
        const text = runs.find((x) => x.run === r.run)?.text ?? "";
        const trees = tables(text).units.map((u) => u.worktree).filter((w) => w?.startsWith("/"));
        ui.repos[r.run] = await repoOf([r.agent?.cwd, ...trees]);
      }
      await context(rows);
      askGitHub(ui);
    } catch (e) {
      ui.note = String(e.message ?? e);
      log("pass failed:", e.stack ?? e);
    } finally {
      busy = false;
      render(ui);
      if (again) { again = false; setTimeout(pass, 200); }
    }
  }

  // Mouse: click reports in SGR form (1000 + 1006). Click selects, double-click acts like Enter.
  process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1000h\x1b[?1006h");
  const restore = () => process.stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?7h\x1b[?25h\x1b[?1049l");
  let lastClick = { i: -1, t: 0 };
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on("data", (d) => {
    let k = d.toString();
    const m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(k);
    if (m) {
      const [btn, row, press] = [+m[1], +m[3], m[4] === "M"];
      if (btn === 64 || btn === 65) k = btn === 64 ? "k" : "j"; // the wheel moves the selection
      else if (btn !== 0 || !press) return;
      else if (ui.collapsed) { request({ toggleBoard: true }); pass(); return; } // a click opens the strip
      else {
        // Rex hands the click to us without moving keyboard focus here, so take it: otherwise
        // keys pressed after a click (p, space, o) go to whichever pane had focus before.
        wsId().then((ws) => ws && R.api("session.focus_block", { block_id: me }, ws)).catch(() => {});
        const i = ui.lineMap?.[row];
        if (i == null) return;
        const now = Date.now();
        const double = lastClick.i === i && now - lastClick.t < 450;
        lastClick = double ? { i: -1, t: 0 } : { i, t: now };
        ui.sel = i;
        if (!double) { render(ui); return; }
        k = "\r";
      }
    }
    const items = boardItems(ui);
    const it = items[ui.sel];
    const row = it?.lead;
    ui.note = "";
    if (k === "\x03" || k === "q") { restore(); rmSync(PIDFILE(), { force: true }); process.exit(0); }
    const openPr = (x) => execFile("open", [x.url ?? prUrl(ui, it?.lead?.run ?? it?.pr?.run, x.pr) ?? `https://github.com/search?q=${x.pr}&type=pullrequests`]);
    if (k === "j" || k === "\x1b[B") ui.sel = Math.min(ui.sel + 1, items.length - 1);
    else if (k === "k" || k === "\x1b[A") ui.sel = Math.max(ui.sel - 1, 0);
    else if (k === "r") pass();
    else if (k === "c") { request({ toggleBoard: true }); pass(); }
    else if (row && k === "p") {
      // Punt: it stays here, dimmed, but stops coming into the slot column until you unpunt it.
      const now = togglePunt(row.run, ui.runs ?? []);
      log(now ? "punted" : "unpunted", row.run);
      ui.note = now ? `punted ${row.short}` : `unpunted ${row.short}`;
      pass();
    }
    else if (it?.pr && (k === "\r" || k === "o")) openPr(it.pr);
    else if (row && (k === " " || k === "\x1b[C" || k === "\x1b[D")) {
      if (ui.open.has(row.run) && k !== "\x1b[C") ui.open.delete(row.run);
      else { ui.open.add(row.run); pass(); }
    } else if (row && k === "\r" && OVERVIEW) {
      goSession(row.session_id).then((ok) => { if (!ok) { ui.note = "press ⌘⇧G to go there (or turn on Remote Control in Rex's settings)"; render(ui); } });
    } else if (row && k === "\r") {
      if (row.agent) { request({ bring: row.block }); pass(); } else ui.note = "that lead's pane is closed";
    } else if (row && k === "o") {
      const x = [...row.forYou, ...row.review].find((f) => f.url || f.pr);
      if (x) openPr(x);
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
if (argv.includes("--home")) request({ home: true, block: flag("--home") });
else if (argv.includes("--home-all")) request({ homeAll: true });
else if (argv.includes("--next")) request({ next: true });
else if (argv.includes("--pin")) request({ pin: true });
else if (argv.includes("--toggle-board")) request({ toggleBoard: true });
else if (argv.includes("--selected")) { try { process.stdout.write(readFileSync(SELECTED(), "utf8")); } catch {} }
else if (flag("--bring")) request({ bring: flag("--bring") });
else await main();
