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

// What a lead's Claude is started with. A mini run is the same skill with "mini" in front of the goal.
export function orchestratePrompt(task, mini = false) {
  if (task.startsWith("/orchestrate")) return task;
  return `/orchestrate ${mini && !/^mini\b/i.test(task) ? "mini " : ""}${task}`;
}

// What to do with a promotion request. There is one promote session at a time, so the order and
// the holds live in one place.
//   start    no session: open one
//   restart  its last promotions are done (its state.md is closed): end that session, open a fresh one
//   send     it is working or holding something: the request goes to it
//   stuck    the session is open but Claude isn't running in it
export function promoteStep({ session = null, text = "", claude = false }) {
  if (!session) return "start";
  if (/^\*\*Closed:\*\*/m.test(text)) return "restart";
  return claude ? "send" : "stuck";
}
