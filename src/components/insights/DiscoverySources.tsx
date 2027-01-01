import Link from "next/link";
import { isCalendarDay } from "@/lib/countFrom";
import { addDays } from "@/lib/dates";
import type { Insights } from "@/lib/intelligence/engine";
import { funnelThrough, type FunnelDiagnosis } from "@/lib/intelligence/funnel";
import { rollingMarketsHref } from "@/lib/keyword-lab/market-period";
import { reportedTraffic } from "@/lib/sources/analytics";

type Traffic = NonNullable<NonNullable<FunnelDiagnosis["comparison"]>["traffic"]>;

// Validate both stored totals again. A missing source in a reconciled split
// is a zero, but an absent week on an older snapshot is unknown.
function week(traffic: Traffic, side: "prior" | "current") {
  const sources = traffic.sources?.[side];
  if (!sources || typeof sources !== "object" || Array.isArray(sources)) return;
  const impressions = side === "prior" ? traffic.priorImpressions : traffic.impressions;
  const pageViews = side === "prior" ? traffic.priorViews : traffic.views;
  const split = reportedTraffic({ impressions, pageViews, discoveryReported: true, trafficBySource: sources });
  if (!split) return;
  const search = split["App Store search"], browse = split["App Store browse"];
  const searchImpressions = search?.impressions ?? 0;
  if (searchImpressions !== traffic.search?.[side]) return;
  const searchViews = search?.pageViews ?? 0, browseViews = browse?.pageViews ?? 0;
  const app = split["App referrer"]?.pageViews ?? 0, web = split["Web referrer"]?.pageViews ?? 0;
  const storeViews = searchViews + browseViews;
  const storeImpressions = searchImpressions + (browse?.impressions ?? 0);
  return {
    pageViews, impressions, storeViews, storeImpressions, searchViews, browseViews, app, web,
    other: pageViews - storeViews - app - web,
    overall: impressions ? pageViews / impressions : null,
    store: storeImpressions ? storeViews / storeImpressions : null,
  };
}

function pair(before: number, after: number) {
  return `${before.toLocaleString("en-US")} → ${after.toLocaleString("en-US")}`;
}

function rate(value: number | null) {
  return value === null ? "—" : (100 * value).toFixed(2);
}

export function DiscoverySources({ insights }: { insights: Insights }) {
  if (!isCalendarDay(insights.generatedAt)) return null;
  const through = funnelThrough(insights.generatedAt);
  const apps = Object.entries(insights.apps);
  const rows = apps.flatMap(([id, app]) => {
    const c = app.funnel.comparison;
    if (c?.through !== through || !c.traffic) return [];
    const a = week(c.traffic, "prior"), b = week(c.traffic, "current");
    if (!a || !b) return [];
    const opposite = a.overall !== null && b.overall !== null && a.store !== null && b.store !== null &&
      (b.overall - a.overall) * (b.store - a.store) < 0;
    return [{ id, app, a, b, opposite, change: Math.abs(b.storeViews - a.storeViews) }];
  }).sort((x, y) => Number(y.opposite) - Number(x.opposite) || y.change - x.change || x.app.name.localeCompare(y.app.name));
  if (!rows.length) return null;
  const oppositeCount = rows.filter(r => r.opposite).length;

  return (
    <details id="page-views" className="glass mb-5 scroll-mt-4 px-4 py-2 text-sm">
      <summary className="cursor-pointer py-3 font-semibold">
        Where page views came from
        <span className="ml-2 font-normal text-[var(--ink-2)]">{rows.length} of {apps.length} {apps.length === 1 ? "app" : "apps"}
          {oppositeCount > 0 && ` · ${oppositeCount} with opposite trends`}</span>
      </summary>
      <p className="mb-1">Weeks ending {addDays(through, -7)} and {through}</p>
      <p className="max-w-3xl text-[var(--ink-2)]">
        Apple counts views across all page types. Referrals can add views without a store impression.
        Compare views per 100 impressions across all sources with the same ratio for Search and Browse alone.
        A dash means no impressions. Each count covers events, so the ratios can exceed 100.
      </p>
      <ul className="mt-2 divide-y divide-[var(--line)]">
        {rows.map(({ id, app, a, b, opposite }) => {
          const markets = app.searchMarkets?.through === through;
          return (
            <li key={id} className="grid gap-3 py-4 md:grid-cols-3 md:gap-4">
              <div className="min-w-0 break-words">
                <h3 className="font-semibold">{app.name}</h3>
                {opposite && <p className="mt-1 font-medium">Opposite trends</p>}
                {/^[1-9]\d{0,11}$/.test(id) &&
                  <Link prefetch={false} className="inline-block py-1 underline"
                    href={markets ? rollingMarketsHref(id, { through, metric: "impressions" }) : `/app/${id}`}
                    aria-label={`${markets ? "Search markets" : "App details"} for ${app.name} from page views`}>
                    {markets ? "Search by country" : "App details"}
                  </Link>}
              </div>
              <dl className="min-w-0 space-y-2">
                <div>
                  <dt>All sources per 100</dt>
                  <dd className="num font-semibold">{rate(a.overall)} → {rate(b.overall)}</dd>
                  <dd className="num text-xs text-[var(--ink-2)]">{pair(a.pageViews, b.pageViews)} views<br />
                    {pair(a.impressions, b.impressions)} impressions</dd>
                </div>
                <div>
                  <dt>Search + Browse per 100</dt>
                  <dd className="num font-semibold">{rate(a.store)} → {rate(b.store)}</dd>
                  <dd className="num text-xs text-[var(--ink-2)]">{pair(a.storeViews, b.storeViews)} views<br />
                    {pair(a.storeImpressions, b.storeImpressions)} impressions</dd>
                </div>
              </dl>
              <div>
                <p className="mb-1 font-medium">Page views by source</p>
                <dl className="space-y-1">
                  {([["Search", "searchViews"], ["Browse", "browseViews"], ["App referrals", "app"],
                    ["Web referrals", "web"], ["Other", "other"]] as const).map(([label, key]) => (
                    <div className="flex flex-wrap justify-between gap-x-2" key={key}>
                      <dt>{label}</dt>
                      <dd className="num">{pair(a[key], b[key])}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
