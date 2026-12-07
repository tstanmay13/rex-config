// Kitty graphics protocol: display PNG frames in a terminal that supports it.
// Falls back to half-block rendering (top-half "▀" with 24-bit fg/bg) when
// kitty is not available or --ansi is passed.
//
// Frame extraction: uses ImageMagick to split GIFs into per-frame PNGs (cached
// beside the GIF). Each frame is sent once with an image id (a=t, f=100, chunked base64
// <= 4096, q=2) and then shown and moved with placements (a=p), never sent again.

import { execSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";

const MAGICK = "/opt/homebrew/bin/magick";
const CHUNK_SIZE = 4096; // base64 chars per chunk

// --- Kitty protocol detection ---

export function queryKitty() {
  // Send kitty graphics query and check for OK response.
  // This is synchronous and uses raw terminal I/O.
  return new Promise((resolve) => {
    const query = "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\";
    const wasRaw = process.stdin.isRaw;
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdout.write(query);

    let buf = "";
    const timeout = setTimeout(() => {
      cleanup();
      resolve(false);
    }, 500);

    const onData = (data) => {
      buf += data.toString();
      if (buf.includes("OK")) {
        cleanup();
        resolve(true);
      }
    };

    const cleanup = () => {
      clearTimeout(timeout);
      process.stdin.removeListener("data", onData);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(wasRaw ?? false);
      }
      process.stdin.pause();
    };

    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

// --- Frame extraction from GIF ---

export function extractFrames(gifPath) {
  const dir = dirname(gifPath);
  const base = basename(gifPath, ".gif");
  const framesDir = join(dir, `${base}-frames`);

  // Check if frames already extracted
  if (existsSync(framesDir)) {
    const files = readdirSync(framesDir).filter((f) => f.endsWith(".png")).sort();
    if (files.length > 0) {
      return files.map((f) => join(framesDir, f));
    }
  }

  mkdirSync(framesDir, { recursive: true });

  try {
    execFileSync(MAGICK, [gifPath, "-coalesce", join(framesDir, "frame-%02d.png")], {
      timeout: 30000,
    });
  } catch (e) {
    return [];
  }

  const files = readdirSync(framesDir).filter((f) => f.endsWith(".png")).sort();
  return files.map((f) => join(framesDir, f));
}

// The GIF's frames cropped to `box` ({ x, y, w, h }: where the Pokémon is, across all frames),
// so a placement shows the Pokémon and no empty margin. Cached beside the GIF, per box.
export function extractCropped(gifPath, box) {
  const dir = dirname(gifPath);
  const framesDir = join(dir, `${basename(gifPath, ".gif")}-crop-${box.w}x${box.h}+${box.x}+${box.y}`);
  const list = () => readdirSync(framesDir).filter((f) => f.endsWith(".png")).sort().map((f) => join(framesDir, f));
  if (existsSync(framesDir) && list().length) return list();
  mkdirSync(framesDir, { recursive: true });
  try {
    execFileSync(MAGICK, [gifPath, "-coalesce", "-crop", `${box.w}x${box.h}+${box.x}+${box.y}`, "+repage", join(framesDir, "frame-%02d.png")], { timeout: 30000 });
  } catch {
    return [];
  }
  return list();
}

// --- Frame timing from GIF ---

export function getFrameDelays(gifPath) {
  // Returns array of delays in ms for each frame
  try {
    const out = execFileSync(MAGICK, ["identify", "-format", "%T\\n", gifPath], {
      timeout: 10000,
      encoding: "utf8",
    });
    return out.trim().split("\n").map((d) => Math.max(20, Number(d) * 10)); // centiseconds to ms
  } catch {
    return [125]; // default ~8fps
  }
}

// --- Kitty graphics protocol ---


// Images are sent once each, with an id, and then placed and moved by placement. Sending a
// PNG without an id makes a new image every time, and nothing can delete it by id later, so
// old frames pile up on screen.

// Send a PNG and keep it as image `id`, without showing it.
export function kittyTransmit(pngPath, id) {
  const b64 = readFileSync(pngPath).toString("base64");
  let out = "";
  for (let i = 0; i < b64.length; i += CHUNK_SIZE) {
    const more = i + CHUNK_SIZE < b64.length ? 1 : 0;
    out += i === 0
      ? `\x1b_Ga=t,f=100,i=${id},q=2,m=${more};${b64.slice(i, i + CHUNK_SIZE)}\x1b\\`
      : `\x1b_Gm=${more};${b64.slice(i, i + CHUNK_SIZE)}\x1b\\`;
  }
  return out;
}

// Show image `id` as placement `pid` with its top-left at row, col. C=1 keeps the cursor
// where it is, so a placement near the bottom can't scroll the pane. `size` ({ cols, rows })
// scales it to that many cells; without it the image shows at its own pixel size.
// `z` stacks placements: a higher z draws on top (the yard uses the row, for depth). `off` is a
// pixel offset inside the top-left cell ({ x, y }), for movement smoother than whole cells.
// Placing the same image with the same pid again moves that placement.
export function kittyPlace(id, pid, row, col, size = null, z = 0, off = null) {
  const fit = size ? `,c=${size.cols},r=${size.rows}` : "";
  const px = off ? `,X=${off.x},Y=${off.y}` : "";
  return `\x1b[${row};${col}H\x1b_Ga=p,i=${id},p=${pid}${fit}${px},z=${z},C=1,q=2\x1b\\`;
}

// Remove placement `pid` of image `id`, keeping the image for later frames.
export function kittyUnplace(id, pid) {
  return `\x1b_Ga=d,d=i,i=${id},p=${pid},q=2\x1b\\`;
}

// Remove every placement and free every image.
export function kittyFreeAll() {
  return `\x1b_Ga=d,d=A,q=2\x1b\\`;
}

// --- Half-block fallback rendering ---

// Read PNG pixel data using ImageMagick (returns flat RGBA array, width, height)
export function readPNGPixels(pngPath) {
  try {
    // Get dimensions
    const dims = execFileSync(MAGICK, ["identify", "-format", "%w %h", pngPath], {
      timeout: 5000,
      encoding: "utf8",
    }).trim().split(" ");
    const w = Number(dims[0]);
    const h = Number(dims[1]);

    // Get raw RGBA pixels
    const raw = execFileSync(MAGICK, [
      pngPath, "-depth", "8", "rgba:-",
    ], { timeout: 5000 });

    return { width: w, height: h, data: raw };
  } catch {
    return null;
  }
}

// Render a PNG as half-block characters with 24-bit color
export function halfBlockRender(pngPath, maxCols) {
  const px = readPNGPixels(pngPath);
  if (!px) return "";

  const { width, height, data } = px;
  const cols = Math.min(width, maxCols || width);
  const rows = Math.ceil(height / 2);
  let out = "";

  for (let row = 0; row < rows; row++) {
    const y0 = row * 2;
    const y1 = row * 2 + 1;
    let line = "";
    for (let x = 0; x < cols; x++) {
      const i0 = (y0 * width + x) * 4;
      const i1 = y1 < height ? (y1 * width + x) * 4 : -1;

      const r0 = data[i0], g0 = data[i0 + 1], b0 = data[i0 + 2], a0 = data[i0 + 3];
      const r1 = i1 >= 0 ? data[i1] : 0;
      const g1 = i1 >= 0 ? data[i1 + 1] : 0;
      const b1 = i1 >= 0 ? data[i1 + 2] : 0;
      const a1 = i1 >= 0 ? data[i1 + 3] : 0;

      if (a0 < 128 && a1 < 128) {
        line += " ";
      } else if (a0 < 128) {
        line += `\x1b[38;2;${r1};${g1};${b1}m▄\x1b[0m`; // lower half
      } else if (a1 < 128 || i1 < 0) {
        line += `\x1b[38;2;${r0};${g0};${b0}m▀\x1b[0m`; // upper half
      } else {
        line += `\x1b[38;2;${r0};${g0};${b0};48;2;${r1};${g1};${b1}m▀\x1b[0m`; // both
      }
    }
    out += line + "\n";
  }
  return out;
}
