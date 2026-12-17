// What `ws` decides before it touches Rex. Pure logic, no I/O.

// The options a command takes, split from its words: { words, opts }. `flags` take no value.
export function readArgs(args = [], { values = [], flags = [] } = {}) {
  const words = [], opts = {};
  for (let i = 0; i < args.length; i++) {
    if (values.includes(args[i])) opts[args[i].slice(2)] = args[++i] ?? "";
    else if (flags.includes(args[i])) opts[args[i].slice(2)] = true;
    else words.push(args[i]);
  }
  return { words: words.join(" ").trim(), opts };
}

// The default repository: $WS_REPO, else "repo" in the text of settings.json, else null.
export function defaultRepo(env = {}, text = "") {
  if (env.WS_REPO) return env.WS_REPO;
  try { return JSON.parse(text).repo || null; } catch { return null; }
}

// The GitHub org whose PRs of yours the pad counts and lists: "org" in settings.json, else null
// (the pad then uses the org most open runs are in).
export function settingsOrg(text = "") {
  try { return JSON.parse(text).org || null; } catch { return null; }
}

// What a lead's Claude is started with. A mini run is the same skill with "mini" in front of the goal.
export function orchestratePrompt(task, mini = false) {
  if (task.startsWith("/orchestrate")) return task;
  return `/orchestrate ${mini && !/^mini\b/i.test(task) ? "mini " : ""}${task}`;
}

// The jobs that have one session for all their requests: promotions, so the order and the holds
// live in one place, and reviews, so each one is followed until it merges. `skill` is what the
// session is started with; `name` is the session's label and its folder under runs/.
export const STANDING = {
  promote: { name: "promote", skill: "/promote", ask: 'say what to promote and why: ws promote "<ask>"' },
  review: { name: "reviews", skill: "/pr-reviews", ask: 'say which PRs to review: ws review "<PRs>"' },
};

// What to do with a request for one of them.
//   start    no session: open one
//   restart  its last work is done (its state.md is closed): end that session, open a fresh one
//   send     it is working or holding something: the request goes to it
//   stuck    the session is open but Claude isn't running in it
export function standingStep({ session = null, text = "", claude = false }) {
  if (!session) return "start";
  if (/^\*\*Closed:\*\*/m.test(text)) return "restart";
  return claude ? "send" : "stuck";
}
