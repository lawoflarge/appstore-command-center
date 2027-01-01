import { z } from "zod";
import { isCalendarDay } from "@/lib/countFrom";
import { addDays } from "@/lib/dates";
import type { Insights } from "@/lib/intelligence/engine";
import { funnelThrough } from "@/lib/intelligence/funnel";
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

export function SearchMarkets({ insights }: { insights: Insights }) {
  if (!isCalendarDay(insights.generatedAt)) return null;
  const through = funnelThrough(insights.generatedAt);
  const entries = Object.entries(insights.apps);
  const apps = entries.flatMap(([id, { name, searchMarkets }]) => {
    if (searchMarkets?.through !== through) return [];
    const result = breakdown.safeParse(searchMarkets);
    if (!result.success) return [];
    const group = result.data;
    // Page types are all-or-nothing for the app. A bad split should
    // never hide a valid country total or create a synthetic zero.
    const reconciled = group.downloadsComplete && group.rows.every(({ pages, downloads }) =>
      pages && downloads?.every((count, i) => pages.list[i] + pages.product[i] + pages.other[i] === count));
    if (!reconciled) {
      for (const row of group.rows) delete row.pages;
    }
    return [{ id, name, ...group }];
  });
  if (!apps.length) return null;
  const complete = apps.filter(a => a.downloadsComplete).length;
  return (
    <section className="glass mb-5 px-4 py-4 text-sm" aria-labelledby="search-markets">
      <h2 id="search-markets" className="mb-1 font-semibold">App Store Search by country</h2>
      <p className="mb-1 text-[var(--ink-2)]">Weeks ending {addDays(through, -7)} and {through}</p>
      <p className="text-[var(--ink-2)]">
        {apps.length} of {entries.length} {entries.length === 1 ? "app has" : "apps have"} 14 days of Search traffic by country.
        {" "}{complete} {complete === 1 ? "has" : "have"} complete Search download breakdowns by country for all 14 days.
        First downloads can happen directly in search results.
      </p>
      <MarketRows key={through} apps={apps} />
    </section>
  );
}
