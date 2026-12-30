import {
  salesPath, analyticsPath, ratingsPath, keywordsPath, reviewsPath,
  appMetaPath, configPath, insightsPath, runStatusPath,
  type AppMeta, type Config, type RunStatus, type Review,
  type AnalyticsDay, type KeywordRank, type SalesDay,
} from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";
import type { AppInput } from "@/lib/intelligence/engine";
import { keywordWatches } from "@/lib/intelligence/keywords";
import { mergeReviews } from "@/lib/sources/reviews";
import { mergeDownloads, reconciledTraffic } from "@/lib/sources/analytics";
import { funnelWeeks } from "@/lib/intelligence/funnel";
import { rowsInMonth } from "@/lib/dates";
import { countFromMap, onOrAfter, reviewsOnOrAfter, type CountFromMap } from "@/lib/countFrom";

// Apple's ONGOING analytics report is a rolling window: a date ages out after ~16 days and the
// report then reports it as 0 (or only as a non-download row), which a plain newest-wins merge
// would write straight over the real, previously-collected count — silently zeroing each app's
// oldest day, one per day, and undercounting lifetime downloads (NetGuard lost Jun-1=13 + Jun-2=35).
// Treat an incoming 0 as "no data for this aged day", not a revision: keep the recorded positive.
// A genuine non-zero revision (estimates settling) is still honored.
export function mergeAnalyticsDay(prev: AnalyticsDay, inc: AnalyticsDay): AnalyticsDay {
  const merged: AnalyticsDay = {
    ...inc,
    ...mergeDownloads(prev, inc),
    discoveryReported: inc.discoveryReported || prev.discoveryReported,
    impressions: inc.impressions > 0 ? inc.impressions : prev.impressions,
    pageViews: inc.pageViews > 0 ? inc.pageViews : prev.pageViews,
  };
  // Keep the entire prior split only when both traffic totals aged out.
  // A partial restatement cannot explain a total carried from another report.
  const traffic = inc.impressions || inc.pageViews ? inc : prev;
  if (traffic.impressions === merged.impressions && traffic.pageViews === merged.pageViews) {
    merged.trafficBySource = reconciledTraffic(traffic);
  } else {
    delete merged.trafficBySource;
  }
  return merged;
}

// Build a real intelligence input from the freshly collected analytics + keywords.
function buildAppInput(
  app: AppMeta, analytics: AnalyticsDay[], keywords: KeywordRank[], day: string,
): AppInput {
  const sorted = analytics.filter(r => !r.downloadsPending).sort((a, b) => a.day.localeCompare(b.day));
  const downloads = sorted.map((r) => ({ day: r.day, value: r.downloads }));
  return {
    appId: app.appId, name: app.name,
    downloads, ...funnelWeeks(analytics, day),
    keywords, releases: app.releases,
  };
}

// The current month start and the previous one, as YYYY-MM-01 — enough history for the
// trailing-14-day download series + this-week-vs-last-week funnel even right after a month
// boundary, without fanning out into many file reads.
function recentMonthStarts(day: string): string[] {
  const cur = day.slice(0, 7) + "-01";
  const d = new Date(cur + "T00:00:00.000Z");
  d.setUTCMonth(d.getUTCMonth() - 1);
  return [d.toISOString().slice(0, 7) + "-01", cur];
}

// Build intelligence inputs for EVERY app from the persisted store rather than from the
// in-memory data collected this run. A scheduled batch or a refresh batch only
// touches a subset of apps, but insights must still cover the whole portfolio — reading
// each app's freshly-written analytics + keywords back from the store makes a partial run
// and a full run converge on the same result. Each month file is filtered to its own month
// (rolling-window days can spill across the boundary) so a day is never double-counted, and to
// the app's countFrom (app transfer) so anomaly / funnel / forecast never see an earlier day.
async function buildIntelInputsFromStore(
  store: Store, apps: AppMeta[], day: string, cf: CountFromMap, config: Config,
): Promise<AppInput[]> {
  const months = recentMonthStarts(day);
  return Promise.all(apps.map(async (a) => {
    const files = await Promise.all(
      months.map((m) => store.readJson<AnalyticsDay[]>(analyticsPath(a.appId, m), [])));
    const analytics = onOrAfter(files.flatMap((rows, i) => rowsInMonth(rows, months[i])), cf[a.appId])
      .filter((row) => row.day <= day);
    const watches = keywordWatches(config.apps[a.appId]?.keywords);
    const rankFiles = watches.length ? await Promise.all(
      months.map((m) => store.readJson<KeywordRank[]>(keywordsPath(a.appId, m), []))) : [];
    const ranks = rankFiles.flatMap((rows, i) => rowsInMonth(rows, months[i]));
    const keywords = onOrAfter(ranks, cf[a.appId]).filter((rank) =>
      watches.some((w) => w.country === rank.country && w.term === rank.term));
    return { ...buildAppInput(a, analytics, keywords, day), countFrom: cf[a.appId] };
  }));
}

export interface OrchestratorDeps {
  discoverApps: () => Promise<AppMeta[]>;
  /** Every sales day in the trailing window (day-5…day-1) that has rows, per app — see collectSalesWindow. */
  collectSales: (apps: { appId: string; sku: string }[], day: string) => Promise<Record<string, SalesDay[]>>;
  collectAnalytics: (appId: string) => Promise<Record<string, any>>;
  collectReviews: (appId: string) => Promise<Review[]>;
  recordRelease?: (store: Store, id: string, point: import("./store/paths").RatingPoint, from?: string) => Promise<void>;
  collectRatings: (appId: string, day: string) => Promise<any>;
  collectKeywords: (appId: string, day: string) => Promise<{ rows: KeywordRank[]; error?: string }>;
  runIntelligence: (args: { day: string; apps: AppInput[] }) => Promise<unknown>;
}

export async function runDailyCollection(input: {
  day: string; store: Store; deps: OrchestratorDeps;
  /** Restrict per-app collection to these ids (cron round-robin batch / refresh batch).
   *  Omit to collect every discovered app. An empty array collects no per-app data —
   *  used by the refresh "finish" call that only runs intelligence + status. */
  appIds?: string[];
  /** Run the intelligence pass + finalize run-status health. Default true. The refresh's
   *  per-app batches pass false; one final call passes true. */
  intelligence?: boolean;
}): Promise<RunStatus> {
  const { day, store, deps } = input;
  const runIntel = input.intelligence ?? true;
  const discovered = await deps.discoverApps();
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  // An owner can archive an app after a batch is planned. Keep its saved records
  // available for restoration while excluding it from this run and its status.
  const allApps = discovered.filter((app) => !config.apps[app.appId]?.archived);
  const apps = input.appIds
    ? allApps.filter((a) => input.appIds!.includes(a.appId))
    : allApps;
  // Per-app countFrom (app transfer cutoff, see lib/countFrom.ts): every collector below drops
  // rows dated before it BEFORE writing, so neither Apple's rolling windows nor a re-run can
  // persist the previous owner's history.
  const cf = countFromMap(config);

  const status: RunStatus = {
    lastRun: new Date().toISOString(),
    lastSuccess: "",
    perApp: {},
  };
  // Cap recorded errors: run-status.json is read through the GitHub Contents API, which
  // returns empty content for files over 1 MB. One un-truncated GitHub 502 HTML page
  // (~55 kB) recorded per app pushed the file past that limit and 500'd every page.
  const MAX_MARK_ERROR = 500;
  const mark = (
    id: string, k: string, ok: boolean,
    opts: { error?: string; rows?: number } = {},
  ) => {
    const error = opts.error && opts.error.length > MAX_MARK_ERROR
      ? `${opts.error.slice(0, MAX_MARK_ERROR)}… [truncated]`
      : opts.error;
    (status.perApp[id] ??= {})[k] = {
      ok, at: new Date().toISOString(),
      ...(error ? { error } : {}),
      ...(opts.rows !== undefined ? { rows: opts.rows } : {}),
    };
  };

  // Each app's meta lives at a distinct path, so read+write them in parallel rather
  // than 2×N sequential GitHub round-trips — a serial loop here eats into the 60s
  // Hobby cap and was a contributor to the FUNCTION_INVOCATION_TIMEOUT runs. Guarded
  // per-app so one transient Contents API error doesn't reject the whole collection.
  await Promise.all(apps.map(async (a) => {
    try {
      const prev = await store.readJson<AppMeta | null>(appMetaPath(a.appId), null);
      const merged: AppMeta = prev ? { ...a, firstSeen: prev.firstSeen, hidden: prev.hidden, archived: prev.archived, releases: prev.releases } : a;
      await store.writeJson(appMetaPath(a.appId), merged, `chore(data): meta ${a.appId}`);
      // Success mark, or a stale meta failure (e.g. a transient 409) survives the status
      // merge forever and keeps lastSuccess permanently empty.
      mark(a.appId, "meta", true);
    } catch (e: any) { mark(a.appId, "meta", false, { error: String(e?.message ?? e) }); }
  }));

  const appIds = apps.map((a) => a.appId);
  let salesByApp: Record<string, SalesDay[]> = {};
  // Skip the account-wide sales walk entirely when this run collects no apps (the refresh
  // "finish" phase, appIds: []) — otherwise collectSales walks all 5 lag days looking for a
  // row that can never match an empty app set, burning ~5 sequential ASC TSV fetches for nothing.
  if (apps.length > 0) {
    try {
      salesByApp = await deps.collectSales(apps, day);
      for (const id of Object.keys(salesByApp)) salesByApp[id] = onOrAfter(salesByApp[id], cf[id]);
      appIds.forEach((id) => mark(id, "sales", true, { rows: salesByApp[id]?.length ?? 0 }));
    } catch (e: any) {
      appIds.forEach((id) => mark(id, "sales", false, { error: String(e?.message ?? e) }));
    }
  }

  // Keep network collection parallel within the function budget. The store queues
  // commits because even distinct paths advance the same GitHub branch.
  const perApp = apps.map(async (a) => {
    const id = a.appId;
    const from = cf[id];
    // Sales rows carry lagged report dates (the trailing window, see collectSalesWindow); file
    // each under its own day, grouped per month file so a window spanning a month boundary lands
    // in both files with one write each. The write is guarded (like every other per-app write
    // below): a transient GitHub Contents API error must mark this source failed, never reject
    // Promise.all and 500 the whole cron.
    if (salesByApp[id]?.length) {
      try {
        const byFile = new Map<string, SalesDay[]>();
        for (const sd of salesByApp[id]) {
          const path = salesPath(id, sd.day);
          byFile.set(path, [...(byFile.get(path) ?? []), sd]);
        }
        for (const [path, rows] of byFile) {
          const days = rows.map((r) => r.day);
          await store.upsertDailyArray(path, rows, `data: sales ${id} ${days[0]}..${days[days.length - 1]}`);
        }
      } catch (e: any) { mark(id, "sales", false, { error: String(e?.message ?? e) }); }
    }

    // Collect + persist in one guarded block so a write failure is recorded against the
    // source instead of escaping the parallel pass.
    try {
      const analyticsDays = await deps.collectAnalytics(id);
      const aDays = onOrAfter(Object.values(analyticsDays) as AnalyticsDay[], from);
      // The analytics report is a rolling multi-day window that can straddle a month boundary. File
      // each row under ITS OWN month (like the sales write above) — dumping the whole window into
      // today's month file duplicated late-previous-month days across two files, which double-counts
      // in funnel/breakdown reads and resolves to stale values in day-keyed maps.
      const byMonth = new Map<string, AnalyticsDay[]>();
      for (const r of aDays) {
        const arr = byMonth.get(r.day.slice(0, 7));
        if (arr) arr.push(r); else byMonth.set(r.day.slice(0, 7), [r]);
      }
      for (const rows of byMonth.values()) {
        await store.upsertDailyArray(analyticsPath(id, rows[0].day), rows as any[], `data: analytics ${id} ${rows[0].day.slice(0, 7)}`, mergeAnalyticsDay as (p: any, i: any) => any);
      }
      mark(id, "analytics", true, { rows: aDays.length });
    } catch (e: any) { mark(id, "analytics", false, { error: String(e?.message ?? e) }); }

    try {
      const reviews = reviewsOnOrAfter(await deps.collectReviews(id), from);
      const path = reviewsPath(id);
      if (reviews.length || (await store.readJson<Review[]>(path, [])).length) {
        await store.writeJson(path, reviews, `data: reviews ${id}`, (previous, incoming) =>
          mergeReviews(reviewsOnOrAfter(previous ?? [], from), incoming));
      }
      mark(id, "reviews", true, { rows: reviews.length });
    } catch (e: any) { mark(id, "reviews", false, { error: String(e?.message ?? e) }); }

    try {
      const rp = onOrAfter([await deps.collectRatings(id, day)], from);
      if (rp.length) await store.upsertDailyArray(ratingsPath(id, day), rp, `data: ratings ${id} ${day}`);
      mark(id, "ratings", true, { rows: rp.length });
      if (rp[0]?.releaseUTC && deps.recordRelease) {
        try {
          await deps.recordRelease(store, id, rp[0], from);
        } catch {
          console.warn("Keyword snapshot unavailable. Retrying on the next ratings collection.");
        }
      }
    }
    catch (e: any) { mark(id, "ratings", false, { error: String(e?.message ?? e) }); }

    try {
      const { rows, error } = await deps.collectKeywords(id, day);
      const kr = onOrAfter(rows, from);
      if (kr.length) await store.upsertKeyedArray(
        keywordsPath(id, day), kr, (r) => JSON.stringify([r.day, r.country, r.term]),
        `data: keywords ${id} ${day}`,
      );
      mark(id, "keywords", !error, { rows: kr.length, error });
    } catch (e: any) { mark(id, "keywords", false, { error: String(e?.message ?? e) }); }
  });
  await Promise.all(perApp);

  // Intelligence must reflect EVERY app, not just the ones collected in this (possibly
  // partial) run — the cron processes a rotating batch and the refresh collects in batches.
  // Build the inputs from the persisted store for all active apps so a full run and a
  // batch run converge on the same insights.
  if (runIntel) {
    try {
      const intelInputs = await buildIntelInputsFromStore(store, allApps, day, cf, config);
      const insights = await deps.runIntelligence({ day, apps: intelInputs });
      await store.writeJson(insightsPath(), insights, `data: insights ${day}`);
      // Mark success explicitly — without it, a stale failed mark (and its error string)
      // survives the status merge below forever, since the merge only overwrites keys
      // this run marked.
      allApps.forEach((a) => mark(a.appId, "intelligence", true));
    } catch (e: any) {
      allApps.forEach((a) => mark(a.appId, "intelligence", false, { error: String(e?.message ?? e) }));
    }
  }

  // Merge inside the store's retry loop. Another batch may have committed
  // marks for the same app between our first attempt and a conflict retry.
  status.lastRun = new Date().toISOString();
  let merged = status;
  await store.writeJson(runStatusPath(), status, `data: run-status ${day}`, (previous, incoming) => {
    const perApp = { ...previous?.perApp };
    for (const [id, marks] of Object.entries(incoming.perApp)) {
      const combined = { ...perApp[id] };
      for (const [source, mark] of Object.entries(marks)) {
        if (!(Date.parse(combined[source]?.at) > Date.parse(mark.at))) combined[source] = mark;
      }
      perApp[id] = combined;
    }
    const keepPrevious = previous && Date.parse(previous.lastRun) > Date.parse(incoming.lastRun);
    const lastRun = keepPrevious ? previous.lastRun : incoming.lastRun;
    const activeAppIds = keepPrevious && previous.activeAppIds
      ? previous.activeAppIds : allApps.map((app) => app.appId);
    const failed = activeAppIds.some((id) => Object.values(perApp[id] ?? {}).some((m) => !m.ok));
    merged = { ...previous, activeAppIds, lastRun, lastSuccess: failed ? "" : lastRun, perApp };
    return merged;
  });
  return merged;
}
