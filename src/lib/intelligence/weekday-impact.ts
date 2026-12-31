import { isCalendarDay } from "@/lib/countFrom";
import { addDays, dayRange } from "@/lib/dates";
import type { Insights } from "./engine";
import { funnelThrough, weeklyCoverage, type WeekdayPair } from "./funnel";

const valid = (value: number) => Number.isSafeInteger(value) && value >= 0;
const counts = (rows: Pick<WeekdayPair, "prior" | "current">[]) => ({
  prior: rows.reduce((n, r) => n + r.prior, 0),
  current: rows.reduce((n, r) => n + r.current, 0),
});

function summarize(rows: WeekdayPair[]) {
  const total = { pairs: rows.length, ...counts(rows) };
  const split = rows.flatMap(r => r.search && r.browse &&
    valid(r.search.prior) && valid(r.search.current) && valid(r.browse.prior) && valid(r.browse.current) &&
    r.search.prior + r.browse.prior <= r.prior && r.search.current + r.browse.current <= r.current
    ? [{ search: r.search, browse: r.browse }] : []);
  return {
    ...total,
    search: split.length === rows.length ? counts(split.map(r => r.search)) : undefined,
    browse: split.length === rows.length ? counts(split.map(r => r.browse)) : undefined,
  };
}

// Aggregate only after the visibility and ownership filters in readInsights.
// Old or mixed snapshots must not silently change the set of compared apps.
export function weekdayImpact({ generatedAt, apps }: Insights) {
  if (!isCalendarDay(generatedAt)) return;
  const through = funnelThrough(generatedAt);
  const dates = dayRange(addDays(through, -6), through);
  const groups: WeekdayPair[][] = [];
  for (const app of Object.values(apps)) {
    const waiting = weeklyCoverage(app.funnel) === "waiting";
    if (app.downloadWindow && app.funnel.comparison) return;
    if (waiting && !app.downloadWindow) {
      if (app.weekdayPairs?.length) return;
      continue;
    }
    const c = waiting ? app.downloadWindow : app.funnel.comparison, rows = app.weekdayPairs;
    if (!c?.coverage || c.through !== through || !Array.isArray(rows) || rows.length > 7 ||
        rows.some(r => !r || !dates.includes(r.day) ||
          (app.countFrom && addDays(r.day, -7) < app.countFrom) || !valid(r.prior) || !valid(r.current)) ||
        new Set(rows.map(r => r.day)).size !== rows.length) return;
    const { prior, current } = c.coverage;
    if (!valid(prior) || !valid(current) || prior > 7 || current > 7 ||
        rows.length < prior + current - 7 || rows.length > Math.min(prior, current)) return;
    const expected = prior === 7 && current === 7
      ? { days: 7, prior: c.baselineDownloads, current: c.downloads } : c.matched;
    const observed = counts(rows);
    if (!valid(c.baselineDownloads) || !valid(c.downloads) ||
        observed.prior > c.baselineDownloads || observed.current > c.downloads ||
        (prior === rows.length && observed.prior !== c.baselineDownloads) ||
        (current === rows.length && observed.current !== c.downloads) ||
        !expected || expected.days !== rows.length ||
        observed.prior !== expected.prior || observed.current !== expected.current) return;
    if (rows.length) groups.push(rows);
  }
  const rows = groups.flat();
  if (!rows.length) return;
  const total = summarize(rows);
  if (!valid(total.prior) || !valid(total.current)) return;
  const full = groups.filter(g => g.length === 7);
  const days = dates.map(day => {
    const onDay = summarize(rows.filter(r => r.day === day));
    const remaining = groups.filter(g => g.some(row => row.day !== day)).length;
    const without = onDay.pairs && remaining ? {
      apps: remaining, prior: total.prior - onDay.prior, current: total.current - onDay.current,
    } : undefined;
    const flips = !!without && ((total.current < total.prior && without.current > without.prior) ||
      (total.current > total.prior && without.current < without.prior));
    return { day, ...onDay, without, flips };
  });
  return {
    ...total, apps: groups.length, through, days,
    complete: full.length ? { apps: full.length, ...counts(full.flat()) } : undefined,
  };
}
