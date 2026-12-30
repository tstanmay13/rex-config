// `m` on the pad: open the selected item's file in mddog (https://mddog.dev), which renders
// markdown with real headings, tables and diagrams, and reloads as the lead writes to it.
import { exec } from "./host.js";

// The first markdown report the item's write-up names, else its run's state.md.
export const fileToRead = (x) => (x?.detailRefs ?? []).find((p) => p.endsWith(".md")) ?? x?.state ?? null;

// Opens `file` in a pane next to `block`, filling the tab: half of the pad's width is too narrow
// to read a table in. `q` closes the pane and the tab goes back to how it was. One reader at a
// time. Resolves to what went wrong, or null.
export async function openReader(file, block, run = exec) {
  if (!block) return "this pad isn't running in a Rex pane";
  if ((await run("mdd", ["--version"])).code !== 0) return "mddog isn't installed: brew install mddog";
  const at = await run("rex", ["block", "inspect", block, "--json"]);
  let s;
  try { s = ["-s", JSON.parse(at.stdout).session_id]; } catch { return "couldn't ask Rex about the pad's pane"; }
  const ls = await run("rex", ["block", "ls", ...s, "--json"]);
  try {
    for (const b of JSON.parse(ls.stdout).blocks ?? []) if (b.label === "reader") await run("rex", ["block", "close", ...s, b.block_id]);
  } catch {}
  const made = await run("rex", ["split", ...s, "-b", block, "--label", "reader", "--json", "--", "mdd", file]);
  if (made.code !== 0) return `couldn't open it: ${made.stderr.trim().slice(0, 80)}`;
  try {
    const r = JSON.parse(made.stdout);
    await run("rex", ["block", "zoom", ...s, "-b", r.block_id ?? r.block_ids[0], "--on"]);
  } catch {}
  return null;
}
