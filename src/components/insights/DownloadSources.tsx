import Link from "next/link";
import { isCalendarDay } from "@/lib/countFrom";
import { addDays } from "@/lib/dates";
import type { Insights } from "@/lib/intelligence/engine";
import { funnelThrough, type DownloadWindow } from "@/lib/intelligence/funnel";
import { weekdayImpact } from "@/lib/intelligence/weekday-impact";
import { rollingMarketsHref } from "@/lib/keyword-lab/market-period";
import { checkedRows } from "@/lib/intelligence/market-rows";
import { verifiedSources } from "./WeeklyCoverage";

type Pair = { prior: number; current: number };

// An invalid Search page breakdown must not hide a verified channel count.
function searchPages(matched: DownloadWindow["matched"], search: Pair) {
  const pages = matched?.search?.pages;
  if (!pages) return;
  for (const side of ["prior", "current"] as const) {
    const values = [pages.list, pages.product, pages.other].map(p => p?.[side]);
    if (values.some(n => !Number.isSafeInteger(n) || n < 0) ||
        values.reduce((n, value) => n + value, 0) !== search[side]) return;
  }
  return pages;
}

function Counts({ name, pair }: { name: string; pair: Pair }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3">
      <dt>{name}</dt>
      <dd className="num">{pair.prior.toLocaleString("en-US")} → {pair.current.toLocaleString("en-US")}</dd>
    </div>
  );
}

export function DownloadSources({ insights }: { insights: Insights }) {
  if (!isCalendarDay(insights.generatedAt)) return null;
  const through = funnelThrough(insights.generatedAt);
  const apps = Object.entries(insights.apps);
  const rows = apps.flatMap(([id, app]) => {
    const c = app.funnel.comparison ?? app.downloadWindow, matched = c?.matched;
    if (!/^[1-9]\d{0,11}$/.test(id) || c?.through !== through || c.coverage?.prior !== 7 ||
        c.coverage.current !== 7 || matched?.days !== 7 || matched.prior !== c.baselineDownloads ||
        matched.current !== c.downloads || (app.countFrom !== undefined && !isCalendarDay(app.countFrom))) return [];
    const others = verifiedSources(matched), search = matched.search?.downloads;
    if (!others || !search) return [];
    // Reconcile both channels against the seven eligible daily pairs.
    const daily = weekdayImpact({ generatedAt: insights.generatedAt, apps: { [id]: app } });
    const signal = app.funnel.comparison?.search;
    if (!daily?.complete || !daily.search || !daily.browse ||
        daily.search.prior !== search.prior || daily.search.current !== search.current ||
        daily.browse.prior !== others.browse.prior || daily.browse.current !== others.browse.current ||
        (signal && (signal.prior?.downloads !== search.prior || signal.current?.downloads !== search.current))) return [];
    const pages = searchPages(matched, search);
    const markets = checkedRows(app.searchMarkets);
    const byCountry = markets?.through === through && markets.downloadsComplete && markets.rows.length > 0 &&
      markets.rows.reduce((n, r) => n + r.downloads![0], 0) === search.prior &&
      markets.rows.reduce((n, r) => n + r.downloads![1], 0) === search.current;
    const change = search.current - search.prior;
    return [{ id, app, matched, search, others, pages, change, byCountry }];
  }).sort((a, b) => a.change - b.change || a.app.name.localeCompare(b.app.name));
  if (!rows.length) return null;

  return (
    <details id="first-downloads" className="glass mb-5 scroll-mt-4 px-4 py-2 text-sm">
      <summary className="cursor-pointer py-3 font-semibold">
        Where first downloads came from
        <span className="ml-2 font-normal text-[var(--ink-2)]">{rows.length} of {apps.length} with complete sources</span>
      </summary>
      <p className="mb-1">Weeks ending {addDays(through, -7)} and {through}</p>
      <p className="max-w-3xl text-[var(--ink-2)]">
        Sorted by change in Search downloads, largest losses first. A results list download can skip the product page.
        Apple reports named referrals separately for Monday through Sunday. The dates can differ.
      </p>
      <ul className="mt-2 divide-y divide-[var(--line)]">
        {rows.map(({ id, app, matched, search, others, pages, change, byCountry }) => (
          <li key={id} className="grid gap-3 py-4 md:grid-cols-3 md:gap-6">
            <div className="min-w-0 break-words">
              <h3 className="font-semibold">{app.name}</h3>
              <dl className="mt-1"><Counts name="First downloads" pair={matched} /></dl>
              {change < 0 && matched.current >= matched.prior &&
                <p className="mt-1 text-[var(--ink-2)]">Gains elsewhere offset the Search decline.</p>}
            </div>
            <div>
              <dl className="space-y-1">
                <Counts name="Search" pair={search} />
                {pages && <Counts name="Results list" pair={pages.list} />}
                {pages && <Counts name="Product page" pair={pages.product} />}
                {pages && (pages.other.prior > 0 || pages.other.current > 0) &&
                  <Counts name="Other Search pages" pair={pages.other} />}
              </dl>
              {!pages && <p className="mt-1 text-[var(--ink-2)]">Search page breakdown unavailable</p>}
              {byCountry &&
                <Link prefetch={false} className="inline-block py-2 underline"
                  href={rollingMarketsHref(id, { through, metric: "downloads" })}
                  aria-label={`Search by country for ${app.name} from first downloads`}>Search by country</Link>}
            </div>
            <div>
              <dl className="space-y-1">
                <Counts name="Browse" pair={others.browse} />
                <Counts name="App referrals" pair={others.app} />
                <Counts name="Web referrals" pair={others.web} />
                {(others.other.prior > 0 || others.other.current > 0) &&
                  <Counts name="Other sources" pair={others.other} />}
              </dl>
              <Link prefetch={false} className="inline-block py-2 underline"
                href={`/app/${id}?referrals=1#weekly-referrals`}
                aria-label={`Weekly referrals for ${app.name} from first downloads`}>Weekly referrals</Link>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
