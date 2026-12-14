#!/usr/bin/env node
// pad-render: print the Pad block daily ends each reply with, from the pad's own pad.json, so the
// numbers, links and "(new)" marks are the pad's and never retyped from memory. Daily pastes the
// output as is.
//
// "(new)" marks items the last render didn't show; that list lives in <state>/daily-render.json.
// `--peek` prints without updating it (for a look that isn't a reply).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateHome } from "./lib/host.js";
import { padBlock } from "./pad-model.js";

const read = (p, d) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return d; } };
const padPath = join(stateHome(), "pad.json"), lastPath = join(stateHome(), "daily-render.json");
const pad = read(padPath, null);
if (!pad) { console.log("**Pad**\n\nThe pad hasn't written pad.json yet: is the pad pane running?"); process.exit(1); }
const ageMin = Math.round((Date.now() - Date.parse(pad.at)) / 60000);
const { text, keys } = padBlock(pad, read(lastPath, null)?.keys ?? null);
process.stdout.write(text);
if (ageMin > 2) console.log(`\n(pad.json is ${ageMin} minutes old: the pad may have stopped)`);
if (!process.argv.includes("--peek")) writeFileSync(lastPath, JSON.stringify({ at: new Date().toISOString(), keys }));
