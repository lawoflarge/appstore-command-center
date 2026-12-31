import { env, type Env } from "@/env";
import { berlinDay, ymd } from "@/lib/dates";
import { makeStore, ghBackendFromEnv, type Store } from "@/lib/store/store";
import { runDailyCollection, type OrchestratorDeps } from "@/lib/orchestrator";
import { ascKeyFromEnv, type AscKey } from "@/lib/asc/jwt";
import { discoverApps, ascFetchApps } from "@/lib/sources/apps";
import { collectSalesWindow, ascFetchSalesTsv, convertSalesDayToEur } from "@/lib/sources/sales";
import { ascFetchSubscriptionsTsv, collectSubscriptionsInto, type SubscriptionsResult } from "@/lib/sources/subscriptions";
import { parseAnalyticsGroups, ensureOngoingRequest } from "@/lib/sources/analytics";
import { listOngoingRequests, createOngoingRequest, fetchLatestAnalyticsCsv } from "@/lib/sources/asc-live";
import { mapReviews, ascFetchReviews } from "@/lib/sources/reviews";
import { metadata } from "@/lib/keyword-lab/apple";
import { captureRelease } from "@/lib/keyword-lab/outcomes";
import { collectRatings } from "@/lib/sources/ratings";
import { collectKeywordRanks } from "@/lib/sources/keywords";
import { runIntelligence } from "@/lib/intelligence/engine";
import { keywordWatches } from "@/lib/intelligence/keywords";
import { configPath, admobPath, admobCoveragePath, runStatusPath, type AppMeta, type Config, type RunStatus, type AdMobReportCoverage } from "@/lib/store/paths";
import { selectOldestBatch, selectRoundRobinBatch } from "@/lib/batch";
import { admobConfigured, collectAdmobReport, type AdMobRow } from "@/lib/sources/admob";
import { fetchEurRates, type EurRates } from "@/lib/fx";
import { countFromMap } from "@/lib/countFrom";

export type AdmobResult = { ok: boolean; rows?: number; error?: string };

export interface CollectionResult {
  status: RunStatus;
  admob: AdmobResult;
  subscriptions: SubscriptionsResult;
}

// The five per-app collectors + discovery + intelligence, wired to the live ASC client.
// Shared by every entry point (full run, cron batch, refresh batch, finish) so they behave
// identically — only WHICH apps and WHETHER intelligence runs differ, via runDailyCollection's
// `appIds` / `intelligence` options.
function makeDeps(e: Env, key: AscKey, config: Config, day: string, reportDay: string): OrchestratorDeps {
  return {
    discoverApps: () => discoverApps(ascFetchApps(key), day),
    // Apple's DAILY sales report for `reportDay` doesn't exist yet (it publishes ~24-48h later, longer
    // over weekends), so collect the whole trailing window day-5…day-1 — every day that has rows,
    // not just the newest (see collectSalesWindow for the days the old walk lost).
    collectSales: async (apps) => {
      const byApp = await collectSalesWindow(ascFetchSalesTsv(key, e.ASC_VENDOR_NUMBER), apps, reportDay);
      // Convert each sale's mixed-currency proceeds to EUR with that report day's ECB rates so the
      // revenue surfaces stop counting e.g. 18.49 BRL as 18.49 €. Best-effort: a failed FX fetch
      // falls back to the static table in toEur; a row whose currency wasn't captured (empty
      // proceedsByCcy) is left without proceedsEur so readers fall back to the raw lump.
      const withProceeds = Object.values(byApp).flat()
        .filter((sd) => sd.proceedsByCcy && Object.keys(sd.proceedsByCcy).length > 0);
      const ratesByDay = new Map(await Promise.all(
        [...new Set(withProceeds.map((sd) => sd.day))]
          .map(async (d) => [d, await fetchEurRates(d).catch(() => ({} as EurRates))] as const),
      ));
      for (const sd of Object.values(byApp).flat()) convertSalesDayToEur(sd, ratesByDay.get(sd.day) ?? {});
      return byApp;
    },
    collectAnalytics: async (appId) => {
      const reqId = await ensureOngoingRequest(appId,
        (id) => listOngoingRequests(key, id),
        (id) => createOngoingRequest(key, id));
      const groups = await fetchLatestAnalyticsCsv(key, reqId);
      return parseAnalyticsGroups(groups, appId);
    },
    collectReviews: async (appId) => mapReviews(await ascFetchReviews(key, appId)()),
    recordRelease: (store, id, point, from) => captureRelease(store, id, point, from, () => metadata(id)),
    collectRatings: (appId, d) => collectRatings(appId, ["de", "us", "gb", "nl", "fr"], d),
    collectKeywords: (appId, d) => collectKeywordRanks(appId, keywordWatches(config.apps[appId]?.keywords), d),
    runIntelligence: (args) => runIntelligence(args),
  };
}

// AdMob ad revenue — account-wide, one API call (not per-app). Refreshes a trailing window so
// late estimate revisions land; older months persist in their own append-only files. Never
// throws: a failed AdMob pull must not fail the whole collection.
async function collectAdmobInto(e: Env, store: Store, day: string): Promise<AdmobResult> {
  if (!admobConfigured(e)) return { ok: false };
  try {
    const start = new Date(`${day}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 92);
    const { rows, coverage } = await collectAdmobReport(e, start.toISOString().slice(0, 10), day);
    const byMonth = new Map<string, AdMobRow[]>();
    for (const r of rows) {
      const m = r.day.slice(0, 7);
      const list = byMonth.get(m) ?? [];
      list.push(r);
      byMonth.set(m, list);
    }
    for (const [m, mrows] of byMonth) {
      await store.upsertKeyedArray(
        admobPath(`${m}-01`), mrows,
        (r) => `${r.day}|${r.appId}|${r.adUnit}`, `data: admob ${m}`,
      );
    }
    // Mark coverage only after every row write succeeded. Do not advance the forecast's
    // denominator if part of this account-wide report failed to persist.
    await store.writeJson<AdMobReportCoverage>(admobCoveragePath(), coverage, "data: AdMob report coverage",
      (previous, incoming) => previous && previous.collectedAt > incoming.collectedAt ? previous : incoming);
    return { ok: true, rows: rows.length };
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) };
  }
}

function setup() {
  const e = env();
  const now = new Date();
  // Stamp our own snapshots in Berlin while keeping the providers' rolling
  // request windows unchanged, even in the hours before midnight UTC.
  return { e, key: ascKeyFromEnv(e), store: makeStore(ghBackendFromEnv()), day: berlinDay(now), reportDay: ymd(now) };
}

export async function planCronBatch(size: number, override: number | null) {
  const { key, day, store } = setup();
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  countFromMap(config);
  const apps = await discoverApps(ascFetchApps(key), day);
  const ids = apps.map((a) => a.appId).filter((id) => !config.apps[id]?.archived);
  const plan = { batchOf: ids.length, discovery: { day, apps } };
  if (override !== null) {
    return { ...plan, batch: selectRoundRobinBatch(ids, size, override) };
  }
  // Reserve before starting work. A hard timeout never reaches the status
  // merge, and a concurrent run can change the oldest apps on a 409 retry.
  let batch: string[] = [];
  if (!ids.length) return { ...plan, batch };
  const empty: RunStatus = { lastRun: "", lastSuccess: "", perApp: {} };
  await store.writeJson(runStatusPath(), empty, `data: schedule batch ${day}`, (previous) => {
    const status = previous ?? empty;
    const cronAttempts = { ...status.cronAttempts };
    batch = selectOldestBatch(ids, size, status.perApp, cronAttempts);
    const now = new Date().toISOString();
    for (const id of batch) cronAttempts[id] = now;
    return { ...status, cronAttempts };
  });
  return { ...plan, batch };
}

// ── Refresh: client-orchestrated phases, each bounded well under the 60s cap ──────────────
// The RefreshButton calls these in order: start → collect(batch)×N → finish.

// Phase 1: cheap account-wide work the user most wants fresh on a manual refresh — AdMob is
// near-real-time. Returns the app list so the client can drive the per-app batches.
export async function runRefreshStart(): Promise<{ appIds: string[]; admob: AdmobResult; subscriptions: SubscriptionsResult }> {
  const { e, key, store, day, reportDay } = setup();
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  const countFrom = countFromMap(config); // throws on an invalid value before any collector starts
  const [apps, admob, subscriptions] = await Promise.all([
    discoverApps(ascFetchApps(key), day),
    collectAdmobInto(e, store, reportDay),
    collectSubscriptionsInto(ascFetchSubscriptionsTsv(key, e.ASC_VENDOR_NUMBER), store, reportDay, { countFrom }),
  ]);
  const appIds = apps.map((a) => a.appId).filter((id) => !config.apps[id]?.archived);
  return { appIds, admob, subscriptions };
}

// Phase 2: per-app collection for one batch. No intelligence (deferred to finish) so each call
// stays small.
export async function runCollectBatch(appIds: string[]): Promise<RunStatus> {
  const { e, key, store, day, reportDay } = setup();
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  return runDailyCollection({ day, store, deps: makeDeps(e, key, config, day, reportDay), appIds, intelligence: false });
}

// Phase 3: recompute intelligence across ALL apps from the persisted store + finalize status.
// Collects no per-app data itself (appIds: []).
export async function runFinish(): Promise<RunStatus> {
  const { e, key, store, day, reportDay } = setup();
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  return runDailyCollection({ day, store, deps: makeDeps(e, key, config, day, reportDay), appIds: [], intelligence: true });
}

// ── Cron: one bounded invocation = account-wide AdMob + a rotating app batch + intelligence ──
export async function runCronBatch(
  appIds: string[], discovery?: { day: string; apps: AppMeta[] },
): Promise<CollectionResult> {
  const { e, key, store, day, reportDay } = setup();
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  const countFrom = countFromMap(config); // throws on an invalid value before any collector starts
  const deps = makeDeps(e, key, config, day, reportDay);
  // Only reuse this request's Apple listing. Its firstSeen defaults to the Berlin day.
  if (discovery?.day === day) deps.discoverApps = async () => discovery.apps;
  const [admob, subscriptions, status] = await Promise.all([
    collectAdmobInto(e, store, reportDay),
    collectSubscriptionsInto(ascFetchSubscriptionsTsv(key, e.ASC_VENDOR_NUMBER), store, reportDay, { countFrom }),
    runDailyCollection({ day, store, deps, appIds, intelligence: true }),
  ]);
  return { status, admob, subscriptions };
}

// Full collection — every app in one invocation. Kept for completeness / small portfolios, but
// NOT used by the cron or refresh routes anymore: on the current portfolio it exceeds the 60s
// Hobby cap (FUNCTION_INVOCATION_TIMEOUT / 504). Prefer the batched paths above.
export async function runFullCollection(): Promise<CollectionResult> {
  const { e, key, store, day, reportDay } = setup();
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  const countFrom = countFromMap(config); // throws on an invalid value before any collector starts
  const [status, admob, subscriptions] = await Promise.all([
    runDailyCollection({ day, store, deps: makeDeps(e, key, config, day, reportDay), intelligence: true }),
    collectAdmobInto(e, store, reportDay),
    collectSubscriptionsInto(ascFetchSubscriptionsTsv(key, e.ASC_VENDOR_NUMBER), store, reportDay, { countFrom }),
  ]);
  return { status, admob, subscriptions };
}
