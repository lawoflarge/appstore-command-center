import type { Store } from "@/lib/store/store";
import { salesPath, analyticsPath, appMetaPath, insightsPath, ratingsPath, configPath, runStatusPath, type SalesDay, type AnalyticsDay, type AppMeta, type RatingPoint, type Config, type RunStatus } from "@/lib/store/paths";
import { rowsInMonth, monthsBetween } from "@/lib/dates";
import { totals, analyticsTotals } from "./downloads";
import { loadCountFrom, onOrAfter, firstReportMonth } from "@/lib/countFrom";

export async function buildGlance(store: Store, appIds: string[], month: string) {
  const insights = await store.readJson<any>(insightsPath(), { apps: {} });
  const cf = await loadCountFrom(store);
  // Pass 1: load each visible app's current-month rows and find the SHARED latest day — the max
  // data day across ALL apps. A single global reference day is what keeps the summary, the per-app
  // list and the chart consistent: an app whose newest report is older than the reference day shows
  // N/A for it (see pass 2) instead of contributing a stale value mislabeled with a newer date.
  // Apple publishes analytics 24-48h late, so the reference day is "latest available", not today.
  type Loaded = { id: string; meta: AppMeta; analytics: AnalyticsDay[]; sales: SalesDay[]; ratings: RatingPoint[]; useAnalytics: boolean; ownLatest: string };
  const loaded: Loaded[] = [];
  let latestDay = "";
  for (const id of appIds) {
    const meta = await store.readJson<AppMeta | null>(appMetaPath(id), null);
    if (!meta || meta.hidden || meta.archived) continue;
    // Include the rolling report window before the first Berlin collection. Each file is filtered
    // to its own month (drops cross-month spillover from Apple's rolling window) so a day is
    // canonical to one file. The cap in monthsBetween guards a missing/garbage firstSeen.
    // A transferred app (countFrom, see lib/countFrom.ts) starts its lifetime at the cutoff, and
    // every row before it is dropped, so the previous owner's history never reaches a total.
    const from = cf[id];
    const months = monthsBetween(firstReportMonth(meta.firstSeen || `${month}-01`, from), month);
    const [analyticsByMonth, salesByMonth] = await Promise.all([
      Promise.all(months.map((m) => store.readJson<AnalyticsDay[]>(analyticsPath(id, `${m}-01`), []))),
      Promise.all(months.map((m) => store.readJson<SalesDay[]>(salesPath(id, `${m}-01`), []))),
    ]);
    const analytics = onOrAfter(analyticsByMonth.flatMap((rows, i) => rowsInMonth(rows, `${months[i]}-01`)), from);
    const sales = onOrAfter(salesByMonth.flatMap((rows, i) => rowsInMonth(rows, `${months[i]}-01`)), from);
    let ratings = onOrAfter(await store.readJson<RatingPoint[]>(ratingsPath(id, month + "-01"), []), from);
    const priorMonth = months.at(-2);
    if (!ratings.length && priorMonth) {
      ratings = onOrAfter(await store.readJson<RatingPoint[]>(ratingsPath(id, priorMonth + "-01"), []), from);
    }
    // Prefer analytics — it matches ASC "Analytics → Overview". Sales TSV is the finance report;
    // for free apps it's commonly empty and always lags ~24h.
    const useAnalytics = analytics.length > 0;
    // Robust max over the actual rows — don't assume the on-disk array is sorted ascending.
    // Track BOTH the app's own latest day and the portfolio-wide max (the latter is just the
    // headline "data through" date now, no longer the per-app reference — see pass 2).
    let ownLatest = "";
    for (const r of useAnalytics ? analytics : sales) {
      if ("downloadsPending" in r && r.downloadsPending) continue;
      if (r.day > ownLatest) ownLatest = r.day;
      if (r.day > latestDay) latestDay = r.day;
    }
    loaded.push({ id, meta, analytics, sales, ratings, useAnalytics, ownLatest });
  }
  // Pass 2: per app, the value AT the shared latest day. `today` is null when the app has no row
  // for it yet (cron/Apple hasn't published it for that app) → the UI renders "N/A".
  const apps = [];
  let ratingWeighted = 0;
  let ratingCount = 0;
  for (const { id, meta, analytics, sales, ratings, useAnalytics, ownLatest } of loaded) {
    // Each app reports the value at ITS OWN latest day — NOT the portfolio-wide max. Pinning every
    // app to the global max made any app that lagged even one day show "N/A"; when a single fresher
    // app (e.g. one with a brand-new rolling-window day) pulled the shared reference day ahead of
    // the pack, the whole list went N/A. `today` is null only when the app has no data at all. The
    // app's own date rides along in `latestDay` so the page can label a lagging value honestly.
    const t = useAnalytics ? analyticsTotals(analytics, ownLatest) : totals(sales, ownLatest);
    const lastRating = ratings.at(-1) ?? null;
    if (lastRating && lastRating.count > 0) {
      ratingWeighted += lastRating.avg * lastRating.count;
      ratingCount += lastRating.count;
    }
    apps.push({
      appId: id,
      name: meta.name,
      ...t,
      latestDay: ownLatest,
      rating: lastRating ? { avg: lastRating.avg, count: lastRating.count } : null,
      anomaly: insights.apps?.[id]?.anomaly ?? null,
    });
  }
  return { apps, blendedRating: { avg: ratingCount ? ratingWeighted / ratingCount : 0, count: ratingCount }, latestDay };
}

/**
 * Default visibility = "all discovered, none hidden". Discovered apps come from
 * run-status (every cron writes it). Config is an overlay for hide/archive/keywords;
 * an empty config no longer means "no apps", which was the source of the spurious
 * "No data yet" state on first deploy.
 */
export async function visibleAppIds(store: Store): Promise<string[]> {
  const cfg = await store.readJson<Config>(configPath(), { apps: {} });
  const status = await store.readJson<RunStatus | null>(runStatusPath(), null);
  const discovered = status ? Object.keys(status.perApp) : [];
  return discovered.filter((id) => {
    const c = cfg.apps[id];
    return !c || (!c.hidden && !c.archived);
  });
}
