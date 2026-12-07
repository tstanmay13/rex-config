#!/usr/bin/env node
// slot-idle.js: what the workstation's reply slot shows when no orchestrator needs you.
const C = { dim: "\x1b[38;2;108;112;134m", sub: "\x1b[38;2;166;173;200m", mauve: "\x1b[38;2;203;166;247m", off: "\x1b[0m" };
const draw = () => {
  const cols = process.stdout.columns || 80, rows = process.stdout.rows || 24;
  const lines = [
    `${C.mauve}Nothing needs you right now.${C.off}`,
    "",
    `${C.sub}When an orchestrator asks you something, it moves in here and you answer it directly.${C.off}`,
    `${C.dim}Enter on the board puts any orchestrator here · Cmd-Shift-H switches to daily${C.off}`,
  ];
  const vis = (s) => s.replace(/\x1b\[[0-9;]*m/g, "").length;
  const top = Math.max(0, Math.floor((rows - lines.length) / 2));
  const out = "\x1b[2J\x1b[H" + "\n".repeat(top) + lines.map((l) => " ".repeat(Math.max(0, Math.floor((cols - vis(l)) / 2))) + l).join("\n");
  process.stdout.write(out);
};
process.stdout.write("\x1b[?25l");
draw();
process.stdout.on("resize", draw);
setInterval(() => {}, 1 << 30);
