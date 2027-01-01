import Link from "next/link";
import { marketsHref } from "@/lib/keyword-lab/market-period";
import { addDays } from "@/lib/dates";
import type { AppInsight } from "@/lib/intelligence/engine";
import { weeklyCoverage, type DownloadWindow } from "@/lib/intelligence/funnel";

type Entry = [string, AppInsight];

function searchChange([, app]: Entry) {
  const values = app.funnel.comparison?.traffic?.search;
  return values ? values.current - values.prior : Infinity;
}

function observed(count: number, days: number) {
  return days ? `${count.toLocaleString("en-US")} on ${days} of 7 days` : "No dates reported";
}

function counts(pair: { prior: number; current: number }) {
  return `${pair.prior.toLocaleString("en-US")} → ${pair.current.toLocaleString("en-US")}`;
}

// An older or inconsistent snapshot can still show its original Search detail.
export function verifiedSources(matched: DownloadWindow["matched"]) {
  const sources = matched?.otherSources;
  const search = matched?.search?.downloads;
  if (!matched || !sources || !search) return;
  for (const side of ["prior", "current"] as const) {
    const values = [search, sources.browse, sources.app, sources.web, sources.other].map(row => row?.[side]);
    if (values.some(n => !Number.isSafeInteger(n) || n < 0) ||
        !Number.isSafeInteger(matched[side]) || values.reduce((n, value) => n + value, 0) !== matched[side]) return;
  }
  return sources;
}

export function WeeklyCoverage({ entries }: { entries: Entry[] }) {
  const waiting = entries.filter(([, a]) => weeklyCoverage(a.funnel) === "waiting");
  const partial = entries.filter(([, a]) => weeklyCoverage(a.funnel) === "partial")
    .sort((a, b) => searchChange(a) - searchChange(b) || a[1].name.localeCompare(b[1].name, "en"));
  return (
    <section id="coverage" className="mb-6 scroll-mt-20">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-[var(--ink-2)]">Weekly coverage</h2>
      {partial.length > 0 && (
        <details className="glass mb-3 px-4 py-2 text-sm">
          <summary className="cursor-pointer py-3 font-medium">
            {partial.length} {partial.length === 1 ? "app has" : "apps have"} complete traffic but missing download dates
          </summary>
          <p className="mb-2 text-[var(--ink-2)]">
            Traffic compares the prior week with the latest week, sorted by change in Search impressions.
            Page views include all page types. First downloads cover reported dates only. Missing dates can change the totals.
            Shared weekdays compare only dates Apple reported in both weeks. The Search markets link covers full weeks.
            App and web referrals show the channel only. They don’t identify the referring app or website.
          </p>
          <ul className="divide-y divide-[var(--chart-grid)]">
            {partial.map(([id, app]) => {
              const c = app.funnel.comparison;
              if (!c?.coverage || !c.traffic) return null;
              const { search, priorViews, views } = c.traffic;
              const matched = c.matched;
              const sameDays = matched?.search;
              const pages = sameDays?.pages;
              const sources = verifiedSources(matched);
              return (
                <li key={id} className="grid gap-1 py-3 md:grid-cols-3 md:gap-4">
                  <div className="min-w-0 break-words">
                    <div className="font-semibold">{app.name}</div>
                    {/^[0-9]{1,12}$/.test(id) && (
                      <Link href={search ? marketsHref(id, { through: c.through, metric: "impressions" }) : `/app/${id}`}
                        prefetch={false} className="inline-block py-1 underline"
                        aria-label={search ? `Search markets for ${app.name}, full weeks` : `App details for ${app.name}`}>
                        {search ? "Search markets · full weeks" : "App details"}
                      </Link>
                    )}
                  </div>
                  <div className="num">
                    <p>Search impressions {search
                      ? `${search.prior.toLocaleString("en-US")} → ${search.current.toLocaleString("en-US")}`
                      : "unavailable"}</p>
                    <p>Page views {priorViews.toLocaleString("en-US")} → {views.toLocaleString("en-US")}</p>
                  </div>
                  <div className="text-[var(--ink-2)]">
                    <p className="font-medium">First downloads by week ending</p>
                    <p>{addDays(c.through, -7)} · {observed(c.baselineDownloads, c.coverage.prior)}</p>
                    <p>{c.through} · {observed(c.downloads, c.coverage.current)}</p>
                  </div>
                  {matched && (
                    <div role="group" aria-label={`Shared weekdays for ${app.name}`}
                      className="num mt-1 border-l-2 border-[var(--chart-grid)] pl-3 md:col-span-2 md:col-start-2 md:mt-0">
                      <p className="font-medium">
                        {matched.days === 0 ? "No weekdays reported in both weeks" :
                          `${matched.days} shared ${matched.days === 1 ? "weekday" : "weekdays"} · ${counts(matched)} first downloads`}
                      </p>
                      {matched.days > 0 && sameDays && (
                        <div className="text-[var(--ink-2)]">
                          <div className="flex flex-wrap gap-x-4">
                            {sameDays.impressions && <p>Search impressions {counts(sameDays.impressions)}</p>}
                            {sameDays.downloads && <p>Search first downloads {counts(sameDays.downloads)}</p>}
                          </div>
                          {sameDays.downloads && (pages ? (
                            <p>Results list {counts(pages.list)} · Product page {counts(pages.product)}
                              {pages.other.prior || pages.other.current ? ` · Other ${counts(pages.other)}` : ""}</p>
                          ) : <p>Search page breakdown unavailable</p>)}
                          {sources && (
                            <div className="flex flex-wrap gap-x-4">
                              <p>Browse {counts(sources.browse)}</p>
                              <p>App referrals {counts(sources.app)}</p>
                              <p>Web referrals {counts(sources.web)}</p>
                              {(sources.other.prior > 0 || sources.other.current > 0) &&
                                <p>Other sources {counts(sources.other)}</p>}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {waiting.length > 0 && (
        <p className="text-sm text-[var(--ink-2)]">
          Waiting for two complete weeks of reports for {waiting.map(([, a]) => a.name).join(", ")}.
        </p>
      )}
    </section>
  );
}
