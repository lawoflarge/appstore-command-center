import { AnalyticsChecks } from "@/components/insights/AnalyticsChecks";
import { runStatusPath, type RunStatus } from "@/lib/store/paths";
import { Nav } from "@/components/glass/Nav";
import { isCalendarDay } from "@/lib/countFrom";
import { BERLIN_TIME_ZONE, berlinDay } from "@/lib/dates";
import { Card } from "@/components/glass/Card";
import { DownloadSources } from "@/components/insights/DownloadSources";
import { DiscoverySources } from "@/components/insights/DiscoverySources";
import { SearchMarkets } from "@/components/insights/SearchMarkets";
import { PreviousMonth } from "@/components/insights/PreviousMonth";
import { WeekdayImpact } from "@/components/insights/WeekdayImpact";
import { WeeklyCoverage } from "@/components/insights/WeeklyCoverage";
import { weeklyCoverage } from "@/lib/intelligence/funnel";
import { ActionCard } from "@/components/insights/ActionCard";
import { makeStore, ghBackendFromEnv } from "@/lib/store/store";
import { readInsights } from "@/lib/intelligence/current";
import type { AppInsight } from "@/lib/intelligence/engine";
import { buildActionItems, type ActionItem, type Severity } from "@/lib/intelligence/actions";

export const dynamic = "force-dynamic";

function hasReport({ forecast }: AppInsight) {
  // A positive legacy projection implies at least one reported download.
  return forecast?.reportedThrough === undefined
    ? (forecast?.projected ?? 0) > 0
    : forecast.reportedThrough !== null;
}

const number = (v: number) => v.toLocaleString("en-US");

// Only add reported counts to a forecast when every contributing app has
// dated evidence. A legacy positive projection alone cannot recover it.
function datedForecast({ forecast: f, countFrom }: AppInsight, day: string) {
  const end = f.reportedThrough;
  if (!isCalendarDay(end) || end > day || end.slice(0, 7) !== day.slice(0, 7)) return;
  const first = day.slice(0, 7) + "-01";
  const start = countFrom && countFrom > first ? countFrom : first;
  if (!isCalendarDay(start) || start > end) return;
  const eligible = Number(end.slice(8)) - Number(start.slice(8)) + 1;
  if (f.eligibleDays !== eligible || !f.reportedDays || !Number.isSafeInteger(f.reportedDays) ||
      f.reportedDays < 1 || f.reportedDays > eligible || !Number.isSafeInteger(f.soFar) ||
      f.soFar < 0 || !Number.isFinite(f.projected) || f.projected < f.soFar) return;
  return { end, days: f.reportedDays, eligible, count: f.soFar };
}

function monthSummary(apps: AppInsight[], day: string) {
  const forecasts = apps.map(a => datedForecast(a, day));
  if (!forecasts.length || !forecasts.every(f => f !== undefined)) return;
  const dates = forecasts.map(f => f.end).sort();
  const first = dates[0], last = dates[dates.length - 1];
  return {
    dates: first === last ? `Latest report date ${last}` : `Latest report dates range from ${first} to ${last}`,
    days: forecasts.reduce((s, f) => s + f.days, 0),
    eligible: forecasts.reduce((s, f) => s + f.eligible, 0),
    actual: forecasts.reduce((s, f) => s + f.count, 0),
  };
}

function snapshotMonth(day: string): string {
  const instant = Date.parse(day);
  if (!Number.isFinite(instant)) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: BERLIN_TIME_ZONE, month: "long", year: "numeric",
  }).format(instant);
}

const SECTIONS: { tier: Severity; heading: string }[] = [
  { tier: "critical", heading: "Needs attention" },
  { tier: "opportunity", heading: "Opportunities" },
  { tier: "good", heading: "Good news" },
];

export default async function InsightsPage({ searchParams }: {
  searchParams?: Promise<Partial<Record<"appId" | "through" | "metric", string | string[]>>>;
}) {
  const store = makeStore(ghBackendFromEnv(), { cacheReads: true });
  const insights = await readInsights(store);
  const status = await store.readJson<RunStatus | null>(runStatusPath(), null).catch(() => null);
  const items = buildActionItems(insights);
  const entries = Object.entries(insights.apps) as [string, AppInsight][];

  const critical = items.filter((i) => i.severity === "critical").length;
  const opportunity = items.filter((i) => i.severity === "opportunity").length;
  const month = snapshotMonth(insights.generatedAt);
  const day = month ? berlinDay(new Date(insights.generatedAt)) : "";
  const reporting = entries.filter(([, app]) => hasReport(app));
  const partial = reporting.filter(([, { forecast }]) =>
    forecast.reportedDays !== undefined && forecast.eligibleDays !== undefined &&
    forecast.reportedDays < forecast.eligibleDays).length;
  const projected = Math.round(reporting.reduce((sum, [, app]) => sum + app.forecast.projected, 0));
  const summary = monthSummary(reporting.map(([, app]) => app), day);

  const appsWithItems = new Set(items.map((i) => i.appId));
  const withoutAlerts = entries.filter(([id]) => !appsWithItems.has(id));
  const allClear = withoutAlerts.filter(([, a]) => weeklyCoverage(a.funnel) === "complete").map(([, a]) => a.name);
  const incomplete = entries.filter(([, a]) => weeklyCoverage(a.funnel) !== "complete");

  const byTier = (tier: Severity): ActionItem[] => items.filter((i) => i.severity === tier);

  return (
    <main>
      <Nav />
      <h1 className="mb-1 text-2xl font-bold tracking-tight">Insights</h1>
      <div className="mb-5 text-sm text-[var(--ink-2)]">
        {month && <p>Berlin snapshot · {day}</p>}
        <AnalyticsChecks entries={entries} status={status} now={Date.now()} />
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        <Card className="flex flex-col justify-center max-sm:px-3"><div className="text-[11px] uppercase tracking-wide text-[var(--ink-2)]">Needs attention</div><div className="num mt-1 text-2xl font-bold">{critical}</div></Card>
        <Card className="flex flex-col justify-center max-sm:px-3"><div className="text-[11px] uppercase tracking-wide text-[var(--ink-2)]">Opportunities</div><div className="num mt-1 text-2xl font-bold">{opportunity}</div></Card>
        <Card className="col-span-2">
          <div className="text-[11px] uppercase tracking-wide text-[var(--ink-2)]">Projected first downloads · {month || "This month"}</div>
          {reporting.length > 0 ? (
            <>
              <div className="num mt-1 text-2xl font-bold">{number(projected)}</div>
              {summary && <div className="num text-sm">
                {number(summary.actual)} reported + {number(projected - summary.actual)} estimated
              </div>}
              <div className="text-xs text-[var(--ink-2)]">
                {reporting.length} of {entries.length} {entries.length === 1 ? "app" : "apps"} reporting
                {partial > 0 && <span className="block">
                  {partial === 1 ? "1 forecast uses a partial month" : `${partial} forecasts use partial months`} with missing days
                </span>}
              </div>
            </>
          ) : <div className="mt-1 text-sm">Awaiting reports</div>}
        </Card>
      </div>

      <PreviousMonth entries={entries} day={day} />

      {SECTIONS.map(({ tier, heading }) => {
        const tierItems = byTier(tier);
        if (tierItems.length === 0) return null;
        return (
          <section key={tier} className="mb-6">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-[var(--ink-2)]">{heading}</h2>
            <div className="grid gap-3">
              {tierItems.map((item, i) => (
                <ActionCard key={`${item.appId}-${item.kind}-${i}`} item={item} />
              ))}
            </div>
          </section>
        );
      })}

      {items.length === 0 && entries.length > 0 && !incomplete.length && (
        <Card>No alerts in this snapshot.</Card>
      )}

      <WeekdayImpact insights={insights} />
      <SearchMarkets insights={insights} query={await searchParams} />
      <DownloadSources insights={insights} />
      <DiscoverySources insights={insights} />
      {incomplete.length > 0 && <WeeklyCoverage entries={incomplete} />}

      {(items.length > 0 || incomplete.length > 0) && allClear.length > 0 && (
        <p className="mb-6 text-sm text-[var(--ink-2)]">No alerts for {allClear.join(", ")}.</p>
      )}

      {reporting.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-[var(--ink-2)]">{month || "Monthly"} forecast</h2>
          {summary && <p className="mb-3 text-sm text-[var(--ink-2)]">
            {summary.dates}. The forecast includes counts for{" "}
            {number(summary.days)} of {number(summary.eligible)} eligible {summary.eligible === 1 ? "app-day" : "app-days"}{" "}
            through each app’s latest report.
            {partial > 0 && " The estimate covers days after each app’s last report. It leaves earlier gaps unfilled."}
          </p>}
          <div className="grid gap-2">
            {entries.map(([id, a]) => (
              <div key={id} className="flex items-center flex-wrap justify-between gap-2 rounded-lg bg-[var(--chart-grid)] px-3 py-1.5 text-sm">
                <span className="min-w-0 break-words">{a.name}</span>
                <span className="num ml-auto min-w-0 text-right">
                  {hasReport(a) ? (
                    <>
                      {datedForecast(a, day) && <>{number(a.forecast.soFar)} reported · </>}
                      {number(Math.round(a.forecast.projected))} projected
                      {a.forecast.band && a.forecast.reportedDays === a.forecast.eligibleDays && (a.forecast.reportedDays ?? 0) > 1 && (
                        <span className="ml-1 text-xs text-[var(--ink-2)]">({Math.round(a.forecast.band.low)}–{Math.round(a.forecast.band.high)})</span>
                      )}
                      {a.forecast.reportedThrough && (
                        <span className="block text-xs text-[var(--ink-2)]">
                          Through {a.forecast.reportedThrough}
                          {a.forecast.reportedDays !== undefined && a.forecast.eligibleDays !== undefined &&
                            a.forecast.reportedDays !== a.forecast.eligibleDays &&
                            ` · ${a.forecast.reportedDays} of ${a.forecast.eligibleDays} days reported`}
                        </span>
                      )}
                    </>
                  ) : "Awaiting report"}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {entries.length === 0 && (
        <Card>No insights yet.</Card>
      )}
    </main>
  );
}
