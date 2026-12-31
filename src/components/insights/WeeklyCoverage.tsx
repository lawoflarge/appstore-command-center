import Link from "next/link";
import { marketsHref } from "@/lib/keyword-lab/market-period";
import { addDays } from "@/lib/dates";
import type { AppInsight } from "@/lib/intelligence/engine";
import { weeklyCoverage } from "@/lib/intelligence/funnel";

type Entry = [string, AppInsight];

function searchChange([, app]: Entry) {
  const values = app.funnel.comparison?.traffic?.search;
  return values ? values.current - values.prior : Infinity;
}

function observed(count: number, days: number) {
  return days ? `${count.toLocaleString("en-US")} on ${days} of 7 days` : "No dates reported";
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
            Shared weekdays compare only days that Apple reported in both weeks.
          </p>
          <ul className="divide-y divide-[var(--chart-grid)]">
            {partial.map(([id, app]) => {
              const c = app.funnel.comparison;
              if (!c?.coverage || !c.traffic) return null;
              const { search, priorViews, views } = c.traffic;
              const matched = c.matched;
              return (
                <li key={id} className="grid gap-1 py-3 md:grid-cols-3 md:gap-4">
                  <div className="min-w-0 break-words">
                    <div className="font-semibold">{app.name}</div>
                    {/^[0-9]{1,12}$/.test(id) && (
                      <Link href={search ? marketsHref(id, { through: c.through, metric: "impressions" }) : `/app/${id}`}
                        prefetch={false} className="inline-block py-1 underline"
                        aria-label={`${search ? "Search markets" : "App details"} for ${app.name}`}>
                        {search ? "Search markets" : "App details"}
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
                    {matched && (
                      <p className="mt-1 font-medium text-[var(--ink)]">
                        {matched.days === 0 ? "No weekdays reported in both weeks" :
                          `${matched.days} shared ${matched.days === 1 ? "weekday" : "weekdays"} · ${matched.prior.toLocaleString("en-US")} → ${matched.current.toLocaleString("en-US")} first downloads`}
                      </p>
                    )}
                  </div>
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
