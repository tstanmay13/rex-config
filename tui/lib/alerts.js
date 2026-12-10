// alerts.js: which monitors newly alerted or recovered between two Datadog monitor searches.
// A monitor that re-triggers (a new last_triggered_ts) counts as newly alerting again.
// before: { "<id>": "<label>" } from the last pass, or null on the first pass ever (then what is
// already alerting is reported once, so nothing firing at install time is missed).
const keyOf = (m) => `${m.id}:${m.last_triggered_ts ?? ""}`;

export function describe(m, app) {
  const tags = (m.tags ?? []).filter((t) => /^(severity|env|service|team|priority):/.test(t)).join(",");
  return `${m.name} — ${m.status}${tags ? ` · ${tags}` : ""} · ${app}/monitors/${m.id} (monitor ${m.id})`;
}

export function newAlerts(before, now, app = "https://app.datadoghq.com") {
  const seen = {};
  for (const m of now) seen[keyOf(m)] = describe(m, app);
  const prev = before ?? {};
  const fired = Object.keys(seen).filter((k) => !(k in prev)).map((k) => seen[k]);
  const stillIds = new Set(now.map((m) => String(m.id)));
  const recovered = Object.keys(prev).filter((k) => !(k in seen) && !stillIds.has(k.split(":")[0])).map((k) => prev[k]);
  return { fired, recovered, seen };
}
