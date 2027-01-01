import Link from "next/link";
import { Nav } from "@/components/glass/Nav";
import { Stat } from "@/components/glass/Stat";
import { Card } from "@/components/glass/Card";
import { makeStore, ghBackendFromEnv } from "@/lib/store/store";
import { buildGlance, visibleAppIds } from "@/lib/aggregate/api";
import { downloadCoverage } from "@/lib/aggregate/downloads";
import { runStatusPath, dashboardsPath, type RunStatus } from "@/lib/store/paths";
import { readInsights } from "@/lib/intelligence/current";
import { weeklyCoverage } from "@/lib/intelligence/funnel";
import { buildActionItems } from "@/lib/intelligence/actions";
import { ActionCard } from "@/components/insights/ActionCard";
import { syncCoverage, syncFailures } from "@/lib/batch";
import { berlinDay, berlinTime } from "@/lib/dates";
import { ConfigurableDashboard } from "@/components/dashboard/ConfigurableDashboard";
import { defaultsFor } from "@/lib/dashboards/defaults";
import { migrateSlice } from "@/lib/dashboards/migrate";
import { loadRawBundle } from "@/lib/aggregate/rawBundle";
import type { DashboardsFile } from "@/lib/dashboards/types";

export const dynamic = "force-dynamic";

function fmtAgo(iso: string): string {
  if (!iso) return "never";
  const ms = Date.now() - new Date(iso).getTime();
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return `${Math.max(1, Math.floor(ms / 60_000))} min ago`;
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "2026-05-31" → "31 May". Parsed from the string parts (no Date) to avoid any
// timezone shift on the date label.
function fmtDay(iso: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${d} ${MONTHS[m - 1]}`;
}

export default async function Glance() {
  const store = makeStore(ghBackendFromEnv(), { cacheReads: true });
  const status = await store.readJson<RunStatus | null>(runStatusPath(), null);
  const ids = await visibleAppIds(store);
  const today = berlinDay();
  const g = await buildGlance(store, ids, today.slice(0, 7), today);
  const dashboards = await store.readJson<DashboardsFile>(dashboardsPath(), { byId: {} });
  const glanceSlice = migrateSlice(dashboards.byId["glance"] ?? defaultsFor("glance"));
  const raw = await loadRawBundle(store, ids, today);
  const insights = await readInsights(store);
  const topActions = buildActionItems(insights).slice(0, 3);
  const incomplete = Object.values(insights.apps).filter(a => weeklyCoverage(a.funnel) !== "complete").length;
  const dashboardApps = ids.map((id) => ({ id, name: raw.apps[id]?.name ?? id }));
  const total = g.apps.reduce((s, a) => s + a.total, 0);
  const rating = g.blendedRating;
  const active = new Set(status?.activeAppIds ?? ids);
  const visibleActive = ids.filter((id) => active.has(id));
  const { shared, latest, pending, unreported } = downloadCoverage(raw.analytics, visibleActive, today);
  const daily = shared ?? latest;
  const dayLabel = shared ? "Downloads" : "Partial downloads";
  const appName = (id: string) => raw.apps[id]?.name ?? id;
  const coverage = syncCoverage(visibleActive, status?.perApp ?? {}, Date.now());
  const failures = syncFailures(visibleActive, status?.perApp ?? {});
  const syncedAt = status?.lastRun && berlinTime(status.lastRun);
  const lastRunCopy = status && syncedAt
    ? `Last sync ${syncedAt} in Berlin (${fmtAgo(status.lastRun)}) · Analytics checked in the last 24 hours for ${coverage.recent} of ${visibleActive.length} active apps`
    : "No sync yet. Use Refresh to collect your first reports.";
  return (
    <main>
      <Nav asOf={today} />
      <h1 className="mb-5 text-2xl font-bold tracking-tight">Glance</h1>
      <div className="mb-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="First-time downloads" value={total.toLocaleString()} />
        <Stat label={daily ? `${dayLabel} on ${fmtDay(daily.day)}` : "Daily downloads"} value={daily?.downloads.toLocaleString() ?? "N/A"} />
        <Stat label="Daily average (28 days)" value={shared?.total28 == null ? "N/A" : (shared.total28 / 28).toFixed(1)} />
        <Stat label="Avg rating" value={rating.count ? `${rating.avg.toFixed(2)}★` : "—"} />
      </div>
      <div className="mb-5 space-y-1 text-xs leading-relaxed text-[var(--ink-2)]">
        {shared && <p>
          {fmtDay(shared.day)} is the latest date shared by {shared.apps} reporting {shared.apps === 1 ? "app" : "apps"}.
          {shared.total28 != null && ` The 28-day average ends on ${fmtDay(shared.day)}.`}
        </p>}
        {latest && pending.length > 0 && (
          <details>
            <summary className="cursor-pointer text-[var(--accent)]">
              {fmtDay(latest.day)} · {latest.downloads.toLocaleString()} first-time {latest.downloads === 1 ? "download" : "downloads"} from {latest.apps} of {latest.apps + pending.length} reporting apps · {pending.length} pending
            </summary>
            <p className="mt-1">Missing download reports for {pending.map(appName).join(", ")}.</p>
          </details>
        )}
        {latest && !shared && <p>The latest subtotal includes only apps with a download report for that date. Missing reports stay unknown.</p>}
        {latest && shared?.total28 == null && <p>The average needs 28 days of complete download reports.</p>}
        {unreported.length > 0 && (
          <details>
            <summary className="cursor-pointer">{unreported.length} {unreported.length === 1 ? "app has" : "apps have"} no download history in App Store Analytics yet.</summary>
            <p>{unreported.map(appName).join(", ")}</p>
          </details>
        )}
      </div>
      <div className="mb-5">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--ink-2)]">Needs your attention</h2>
          <Link href="/insights" className="text-xs text-[var(--accent)] hover:underline">View all →</Link>
        </div>
        {topActions.length > 0 ? (
          <div className="glass divide-y divide-[var(--chart-grid)] px-4 py-1">
            {topActions.map((item, i) => (
              <ActionCard key={`${item.appId}-${item.kind}-${i}`} item={item} variant="compact" />
            ))}
          </div>
        ) : (
          <p className="text-sm text-[var(--ink-2)]">
            {!Object.keys(insights.apps).length ? "Awaiting current insights." :
              incomplete === Object.keys(insights.apps).length ? "Waiting for complete weekly reports." :
              "No alerts from complete reports."}
          </p>
        )}
        {incomplete > 0 && (
          <p className="mt-2 text-xs text-[var(--ink-2)]">
            {incomplete} {incomplete === 1 ? "app is" : "apps are"} missing weekly data.{" "}
            <Link href="/insights#coverage" className="underline">Check coverage</Link>
          </p>
        )}
      </div>
      <div className="mb-4 space-y-2">
        <p className="text-xs text-[var(--muted,#666)]">{lastRunCopy}</p>
        {coverage.failed > 0 && (
          <details className="text-xs text-[var(--bad)]">
            <summary className="cursor-pointer">
              {coverage.failed} {coverage.failed === 1 ? "app has" : "apps have"} a failed sync. Show affected sources
            </summary>
            <ul className="mt-1 space-y-1">
              {failures.map(({ id, sources }) => (
                <li key={id}><Link className="underline" href={`/app/${id}`}>{appName(id)}</Link> · {sources.join(", ")}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div className="grid gap-3">
        {g.apps.map((a) => (
          <Link key={a.appId} href={`/app/${a.appId}`} className="glass glass-link block p-5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate font-semibold">{a.name}</span>
              <span className="flex items-center gap-2 whitespace-nowrap">
                {a.rating?.count ? <span className="text-xs text-[var(--star)]">★ {a.rating.avg.toFixed(2)}</span> : null}
                {a.today === null ? (
                  <span className="num text-lg text-[var(--ink-2)]" title="No download data yet">N/A</span>
                ) : (
                  <span className="num text-lg">
                    <span className="font-semibold">{a.today}</span> latest
                    {a.latestDay && a.latestDay !== daily?.day ? (
                      <span className="ml-1 text-xs text-[var(--ink-2)]" title="Latest report for this app">· {fmtDay(a.latestDay)}</span>
                    ) : null}
                  </span>
                )}
                <span aria-hidden className="text-[var(--ink-2)]">›</span>
              </span>
            </div>
            {a.anomaly?.watchOnly ? (
              <div className="mt-2 text-sm text-[var(--ink-2)]">Watch downloads · One more first download on {fmtDay(a.anomaly.day)} would have cleared the alert.</div>
            ) : a.anomaly && (
              <div className={`mt-2 text-sm ${a.anomaly.direction === "drop" ? "text-[var(--bad)]" : "text-[var(--ok)]"}`}>
                {a.anomaly.direction === "drop" ? "▼" : "▲"} {a.anomaly.metric}: {a.anomaly.cause}
              </div>
            )}
          </Link>
        ))}
        {g.apps.length === 0 && status && (
          <Card>
            <div className="text-sm">
              No apps to show yet. Apple&apos;s sales and analytics reports can take a day or
              two to arrive. Scheduled checks rotate through apps.
            </div>
          </Card>
        )}
        {g.apps.length === 0 && !status && (
          <Card>No sync yet. Select Refresh or wait for the next scheduled check.</Card>
        )}
      </div>
      <ConfigurableDashboard id="glance" initial={glanceSlice} raw={raw} apps={dashboardApps} />
    </main>
  );
}
