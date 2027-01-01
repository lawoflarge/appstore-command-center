import { z } from "zod";
import { isCalendarDay } from "@/lib/countFrom";
import { addDays } from "@/lib/dates";
import type { Insights } from "@/lib/intelligence/engine";
import { funnelThrough } from "@/lib/intelligence/funnel";
import { marketPeriod } from "@/lib/keyword-lab/market-period";
import { MarketRows } from "./MarketRows";

// Persisted snapshots can predate today's contract. Check the whole app
// before sending just these aggregate fields across the client boundary.
const pair = z.tuple([z.int().nonnegative(), z.int().nonnegative()]);
const breakdown = z.object({
  through: z.string(),
  downloadsComplete: z.boolean(),
  rows: z.array(z.object({
    country: z.string().regex(/^[A-Z]{2}$/),
    impressions: pair,
    views: pair,
    downloads: pair.optional(),
    pages: z.object({ list: pair, product: pair, other: pair }).optional().catch(undefined),
  })).max(26 * 26),
}).refine(group =>
  group.rows.every(row => group.downloadsComplete === Boolean(row.downloads)) &&
  new Set(group.rows.map(row => row.country)).size === group.rows.length);

const pairedDates = z.array(z.string().refine(isCalendarDay)).min(1).max(6);

export function checkedRows(value: unknown) {
  const result = breakdown.safeParse(value);
  if (!result.success) return;
  const group = result.data;
  // Page types are all-or-nothing for the app. A bad split should
  // never hide a valid country total or create a synthetic zero.
  const reconciled = group.downloadsComplete && group.rows.every(({ pages, downloads }) =>
    pages && downloads?.every((count, i) => pages.list[i] + pages.product[i] + pages.other[i] === count));
  if (!reconciled) for (const row of group.rows) delete row.pages;
  return group;
}

type CheckedMarkets = NonNullable<ReturnType<typeof checkedRows>>;

function sharedDays(app: Insights["apps"][string], weekly: CheckedMarkets) {
  const { through } = weekly;
  const detail = app.searchMarkets?.paired;
  const c = app.funnel?.comparison;
  const matched = c?.matched;
  const summary = matched?.search;
  const pairs = app.weekdayPairs;
  if (!detail || c?.through !== through || !c.coverage ||
      !summary?.downloads || !summary.impressions || !Array.isArray(pairs)) return;
  const { prior, current } = c.coverage;
  if (![prior, current].every(n => Number.isInteger(n) && n <= 7 && n >= pairs.length) ||
      pairs.length < prior + current - 7) return;
  const parsed = pairedDates.safeParse(detail.dates);
  if (!parsed.success) return;
  const dates = parsed.data;
  if (dates.length !== matched?.days || dates.length !== pairs.length || dates.some((day, i) =>
    day < addDays(through, -6) || day > through || day !== pairs[i]?.day ||
    (i > 0 && dates[i - 1] >= day) || (app.countFrom && addDays(day, -7) < app.countFrom))) return;
  const rows = checkedRows({ through, downloadsComplete: true, rows: detail.rows })?.rows;
  if (!rows) return;
  const sides = ["prior", "current"] as const;
  // A stale subgroup can have a plausible total but contradict its parent.
  const traffic = new Map(weekly.rows.map(row => [row.country, row]));
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!sides.every((side, i) => {
    const total = i ? c.downloads : c.baselineDownloads;
    if (!valid(total) || !valid(matched[side]) || matched[side] > total ||
        (c.coverage![side] === pairs.length && matched[side] !== total)) return false;
    return pairs.every(p => p.search && valid(p[side]) && valid(p.search[side]) &&
      (!p.browse || valid(p.browse[side])) && p.search[side] + (p.browse?.[side] ?? 0) <= p[side]) &&
      pairs.reduce((sum, p) => sum + p[side], 0) === matched[side] &&
      pairs.reduce((sum, p) => sum + p.search![side], 0) === summary.downloads![side] &&
      rows.every(row => {
        const full = traffic.get(row.country);
        return row.impressions[i] <= (full?.impressions[i] ?? 0) && row.views[i] <= (full?.views[i] ?? 0);
      });
  })) return;
  type Row = CheckedMarkets["rows"][number];
  const matches = (expected: { prior: number; current: number }, get: (r: Row, i: number) => number) =>
    sides.every((side, i) => Number.isSafeInteger(expected[side]) &&
      rows.reduce((sum, row) => sum + get(row, i), 0) === expected[side]);
  if (!matches(summary.downloads, (r, i) => r.downloads![i]) ||
      !matches(summary.impressions, (r, i) => r.impressions[i])) return;
  const pages = summary.pages;
  if (!pages || !(["list", "product", "other"] as const).every(k =>
    pages[k] && matches(pages[k], (r, i) => r.pages?.[k][i] ?? NaN))) {
    for (const row of rows) delete row.pages;
  }
  return { dates, rows };
}

export function SearchMarkets({ insights, query }: {
  insights: Insights;
  query?: Partial<Record<"appId" | "through" | "metric", string | string[]>>;
}) {
  if (!isCalendarDay(insights.generatedAt)) return null;
  const through = funnelThrough(insights.generatedAt);
  const entries = Object.entries(insights.apps);
  const apps = entries.flatMap(([id, app]) => {
    if (app.searchMarkets?.through !== through) return [];
    const group = checkedRows(app.searchMarkets);
    if (!group) return [];
    return [{ id, name: app.name, ...group, paired: group.downloadsComplete ? undefined : sharedDays(app, group) }];
  });
  const id = typeof query?.appId === "string" ? query.appId : "";
  const period = /^[1-9]\d{0,11}$/.test(id) && typeof query?.metric === "string"
    ? marketPeriod(query.through, query.metric) : undefined;
  const focus = period?.through === through && apps.some(a => a.id === id)
    ? { appId: id, ...period } : undefined;
  if (!apps.length && !period) return null;
  const complete = apps.filter(a => a.downloadsComplete).length;
  return (
    <section className="glass mb-5 px-4 py-4 text-sm" aria-labelledby="search-markets">
      <h2 id="search-markets" tabIndex={-1} className="mb-1 scroll-mt-4 font-semibold">App Store Search by country</h2>
      {period && !focus && <p className="mb-2 font-medium" role="status">
        {period.through !== through
          ? `This link is for the week ending ${period.through}. The current snapshot covers a different week.`
          : "The app’s country breakdown is unavailable for these dates."}
      </p>}
      <p className="mb-1 text-[var(--ink-2)]">Weeks ending {addDays(through, -7)} and {through}</p>
      <p className="text-[var(--ink-2)]">
        {apps.length} of {entries.length} {entries.length === 1 ? "app has" : "apps have"} 14 days of Search traffic by country.
        {" "}{complete} {complete === 1 ? "has" : "have"} complete Search download breakdowns by country for all 14 days.
        First downloads can happen directly in search results.
        {apps.some(a => a.paired) && " Select a single app to compare shared weekdays where available."}
      </p>
      {!!apps.length && <MarketRows key={[through, focus?.appId, focus?.metric].join("/")} apps={apps} focus={focus} />}
    </section>
  );
}
