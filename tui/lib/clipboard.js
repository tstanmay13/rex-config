// clipboard.js: put HTML and plain text on the macOS clipboard together. Slack pastes the HTML
// with its links; apps that take only text get the plain version. pbcopy writes plain text only,
// so AppKit's pasteboard is set through osascript.
import { exec } from "./host.js";

const PASTE = `ObjC.import("AppKit");
function run(argv) {
  const pb = $.NSPasteboard.generalPasteboard;
  pb.clearContents;
  pb.setStringForType($(argv[0]), $.NSPasteboardTypeHTML);
  pb.setStringForType($(argv[1]), $.NSPasteboardTypeString);
}`;

// Resolves to null on success, or the error text.
export async function copyRich(html, plain) {
  const r = await exec("osascript", ["-l", "JavaScript", "-e", PASTE, html, plain]);
  return r.code === 0 ? null : (r.stderr || "osascript failed").trim();
}
