#!/usr/bin/env node
// scratch-pane: the scratch questions on the home tab, under the pad.
// One line per question (⟳ working, ✓ answered, with its one-line answer), and below the list the
// last lines of the selected question's own tab, so you can read it without going there.
//   n  ask a new question (Backspace, Ctrl-U / Cmd-Backspace, Ctrl-W / Alt-Backspace edit it)      j/k or click  select      d  done (close its tab)      r  refresh
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import * as S from "./lib/scratch.js";
import { stateHome } from "./lib/host.js";

const run = (args) => new Promise((ok) => execFile("rex", args, { maxBuffer: 8 << 20 }, (e, out) => ok(e ? "" : out)));
const C = {
  text: "\x1b[38;2;205;214;244m", dim: "\x1b[38;2;127;132;156m", blue: "\x1b[38;2;137;180;250m",
  green: "\x1b[38;2;166;227;161m", peach: "\x1b[38;2;250;179;135m", sel: "\x1b[48;2;49;50;68m", bold: "\x1b[1m", off: "\x1b[0m",
};
const ui = { list: [], sel: 0, preview: [], note: "", input: null, lineMap: {} };
const cwd = () => { try { return JSON.parse(readFileSync(join(stateHome(), "home.json"), "utf8")).cwd; } catch { return process.env.HOME; } };
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m` : `${Math.round(m / 60)}h`; };
const cut = (s, n) => ([...s].length > n ? `${[...s].slice(0, n - 1).join("")}…` : s);

// The last lines of a question's tab, read from its pane (blank lines dropped).
async function preview(s) {
  if (!s?.session_id || !s.window_id) return [];
  const blocks = JSON.parse((await run(["block", "ls", "-s", s.session_id, "--json"])) || "{}").blocks ?? [];
  const b = blocks.find((x) => x.window_id === s.window_id);
  if (!b) return [];
  const text = await run(["capture", "-s", s.session_id, "-b", b.block_id]);
  return text.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim() && !/^[─━]+$/.test(l.trim()));
}

async function refresh() {
  await S.sweep().catch(() => {});
  const id = ui.list[ui.sel]?.id;
  ui.list = S.list().sort((a, b) => a.at - b.at);
  const i = ui.list.findIndex((s) => s.id === id);
  ui.sel = i >= 0 ? i : Math.min(ui.sel, Math.max(0, ui.list.length - 1));
  ui.preview = await preview(ui.list[ui.sel]);
  render();
}

function render() {
  const cols = process.stdout.columns || 60, rows = process.stdout.rows || 20;
  const out = [], map = {};
  const n = ui.list.length;
  out.push(`${C.bold}${C.blue}Scratch${C.off}${C.dim} · ${n ? `${n} of ${S.MAX_OPEN} open` : "nothing open"}${C.off}`);
  ui.list.forEach((s, i) => {
    const on = i === ui.sel ? C.sel : "";
    const mark = s.answer ? `${C.green}✓` : `${C.peach}⟳`;
    map[out.length + 1] = i;
    out.push(`${on}${mark} ${C.text}${cut(s.question, cols - 10)}${C.dim} ${ago(s.at)}${C.off}`);
    if (s.answer) { map[out.length + 1] = i; out.push(`${on}  ${C.dim}${cut(s.answer, cols - 3)}${C.off}`); }
  });
  if (!n) out.push(`${C.dim}Press n to ask a one-off question in its own Claude tab.${C.off}`);
  const sel = ui.list[ui.sel];
  if (sel) {
    out.push("", `${C.dim}── ${cut(sel.question, cols - 6)} ${"─".repeat(Math.max(0, cols - 6 - Math.min(cols - 6, [...sel.question].length)))}${C.off}`);
    const room = Math.max(0, rows - out.length - 2);
    for (const l of ui.preview.slice(-room)) out.push(`${C.text}${cut(l, cols)}${C.off}`);
  }
  const foot = ui.input != null
    ? `${C.bold}Ask:${C.off} ${ui.input}${C.dim}▏ (Enter to send, Esc to cancel)${C.off}`
    : `${C.dim}${ui.note || "n ask · j/k select · d done · r refresh"}${C.off}`;
  ui.lineMap = map;
  const body = out.slice(0, Math.max(1, rows - 1));
  process.stdout.write("\x1b[H" + body.map((l) => `${l}\x1b[K`).join("\r\n") + "\x1b[J" + `\x1b[${rows};1H${foot}\x1b[K`);
}

async function ask(q) {
  ui.note = "starting…"; render();
  try { const s = await S.ask(q, cwd()); ui.note = `asked: ${s.id}`; } catch (e) { ui.note = cut(e.message.split("\n")[0], 80); }
  await refresh();
}

// ---------- input ----------
const restore = () => process.stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?7h\x1b[?25h\x1b[?1049l");
process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1000h\x1b[?1006h");
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", async (d) => {
  const k = d.toString();
  if (ui.input != null) {
    if (k === "\r") { const q = ui.input.trim(); ui.input = null; if (q) await ask(q); else render(); return; }
    if (k === "\x1b") { ui.input = null; render(); return; }
    // Rex's keys (rex/keys.lua): Cmd-Backspace sends Ctrl-U, Alt-Backspace Ctrl-W.
    if (k === "\x7f" || k === "\b") ui.input = [...ui.input].slice(0, -1).join("");
    else if (k === "\x15") ui.input = "";
    else if (k === "\x17" || k === "\x1b\x7f") ui.input = ui.input.replace(/\S+\s*$/, "");
    else if (k.startsWith("\x1b[200~")) ui.input += k.replace(/\x1b\[20[01]~/g, "").replace(/[\r\n]+/g, " ");
    else if (!k.startsWith("\x1b")) ui.input += k.replace(/[\x00-\x1f]/g, "");
    render();
    return;
  }
  const m = /^\x1b\[<(\d+);(\d+);(\d+)M$/.exec(k);
  if (m) {
    const i = ui.lineMap[+m[3]];
    if (+m[1] === 0 && i != null) { ui.sel = i; ui.preview = await preview(ui.list[i]); render(); }
    return;
  }
  ui.note = "";
  if (k === "\x03") { restore(); process.exit(0); }
  if (k === "n") { ui.input = ""; render(); return; }
  if (k === "j" || k === "\x1b[B") ui.sel = Math.min(ui.sel + 1, ui.list.length - 1);
  else if (k === "k" || k === "\x1b[A") ui.sel = Math.max(ui.sel - 1, 0);
  else if (k === "d" && ui.list[ui.sel]) { await S.done(ui.list[ui.sel].id).catch((e) => { ui.note = e.message; }); }
  else if (k !== "r") return;
  await refresh();
});
process.stdout.on("resize", render);
process.on("SIGTERM", () => { restore(); process.exit(0); });
refresh();
setInterval(refresh, 4000);
