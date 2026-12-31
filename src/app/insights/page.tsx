import { Nav } from "@/components/glass/Nav";
import { BERLIN_TIME_ZONE, berlinDay } from "@/lib/dates";
import { Card } from "@/components/glass/Card";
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

export default async function InsightsPage() {
  const store = makeStore(ghBackendFromEnv(), { cacheReads: true });
  const insights = await readInsights(store);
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
  const projected = reporting.reduce((sum, [, app]) => sum + app.forecast.projected, 0);

  const appsWithItems = new Set(items.map((i) => i.appId));
  const withoutAlerts = entries.filter(([id]) => !appsWithItems.has(id));
  const allClear = withoutAlerts.filter(([, a]) => weeklyCoverage(a.funnel) === "complete").map(([, a]) => a.name);
  const incomplete = entries.filter(([, a]) => weeklyCoverage(a.funnel) !== "complete");

  const byTier = (tier: Severity): ActionItem[] => items.filter((i) => i.severity === tier);

  return (
    <main>
      <Nav />
      <h1 className="mb-1 text-2xl font-bold tracking-tight">Insights</h1>
      <p className="mb-5 text-sm text-[var(--ink-2)]">
        {month && <>Berlin snapshot · {day}. </>}
        We check for new data about every four hours.
      </p>

      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
        <Card><div className="text-[11px] uppercase tracking-wide text-[var(--ink-2)]">Needs attention</div><div className="num mt-1 text-2xl font-bold">{critical}</div></Card>
        <Card><div className="text-[11px] uppercase tracking-wide text-[var(--ink-2)]">Opportunities</div><div className="num mt-1 text-2xl font-bold">{opportunity}</div></Card>
        <Card>
          <div className="text-[11px] uppercase tracking-wide text-[var(--ink-2)]">Projected downloads · {month || "This month"}</div>
          {reporting.length > 0 ? (
            <>
              <div className="num mt-1 text-2xl font-bold">{Math.round(projected).toLocaleString("en-US")}</div>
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

      {incomplete.length > 0 && <WeeklyCoverage entries={incomplete} />}

      {(items.length > 0 || incomplete.length > 0) && allClear.length > 0 && (
        <p className="mb-6 text-sm text-[var(--ink-2)]">No alerts for {allClear.join(", ")}.</p>
      )}

      {reporting.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-[var(--ink-2)]">{month || "Monthly"} forecast</h2>
          <div className="grid gap-2">
            {entries.map(([id, a]) => (
              <div key={id} className="flex items-center flex-wrap justify-between gap-2 rounded-lg bg-[var(--chart-grid)] px-3 py-1.5 text-sm">
                <span className="min-w-0 break-words">{a.name}</span>
                <span className="num ml-auto text-right">
                  {hasReport(a) ? (
                    <>
                      {Math.round(a.forecast.projected).toLocaleString("en-US")}
                      {a.forecast.band && a.forecast.reportedDays === a.forecast.eligibleDays && (a.forecast.reportedDays ?? 0) > 1 && (
                        <span className="ml-1 text-xs text-[var(--ink-2)]">({Math.round(a.forecast.band.low)}–{Math.round(a.forecast.band.high)})</span>
                      )}
                      {a.forecast.reportedThrough && (
                        <span className="block text-xs text-[var(--ink-2)]">
                          Through {a.forecast.reportedThrough}
                          {a.forecast.reportedDays !== a.forecast.eligibleDays &&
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
