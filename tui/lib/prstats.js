// prstats.js: how many PRs you merged and opened in a GitHub org, today, this week (from Monday),
// this month and all time. Counts come from GitHub search (author:@me), so they cover every repo
// in the org. Eight searches per refresh; the pad refreshes every 15 minutes.
import { exec } from "./host.js";

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// The first day of each period, local time, as YYYY-MM-DD; all time has none.
export function periods(now = new Date()) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const week = new Date(day); week.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  return { today: ymd(day), week: ymd(week), month: ymd(month), all: null };
}

export function queries(owner, now = new Date()) {
  const out = [];
  for (const [period, since] of Object.entries(periods(now))) {
    out.push({ what: "merged", period, q: `author:@me org:${owner} is:pr is:merged${since ? ` merged:>=${since}` : ""}` });
    out.push({ what: "opened", period, q: `author:@me org:${owner} is:pr${since ? ` created:>=${since}` : ""}` });
  }
  return out;
}

// { merged: { today, week, month, all }, opened: {…}, at } or null when GitHub can't be asked.
export async function prStats(owner, now = new Date()) {
  const got = { merged: {}, opened: {}, at: now.getTime() };
  for (const x of queries(owner, now)) {
    const r = await exec("gh", ["api", "-X", "GET", "search/issues", "-f", `q=${x.q}`, "-f", "per_page=1", "-q", ".total_count"]);
    if (r.code !== 0) return null;
    got[x.what][x.period] = Number(r.stdout.trim());
  }
  return got;
}
