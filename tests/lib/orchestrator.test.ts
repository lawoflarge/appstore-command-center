import { test, expect, vi } from "vitest";
import { mergeAnalyticsDay, runDailyCollection } from "@/lib/orchestrator";
import { runIntelligence } from "@/lib/intelligence/engine";
import { readInsights } from "@/lib/intelligence/current";
import { parseAnalyticsGroups } from "@/lib/sources/analytics";
import { makeStore } from "@/lib/store/store";

test("daily merges only keep traffic splits from a single matching Discovery revision", () => {
  const row = (impressions: number, pageViews: number, source: string) => ({
    day: "2026-06-02", impressions, pageViews, downloads: 0,
    sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {},
    trafficBySource: { [source]: { impressions, pageViews } },
  });
  const prior = row(120, 25, "App Store browse");
  const downloadOnly = { ...row(0, 0, "Web referrer"), downloads: 6, trafficBySource: undefined };
  expect(mergeAnalyticsDay(prior, downloadOnly)).toMatchObject({
    impressions: 120, pageViews: 25, downloads: 6, trafficBySource: prior.trafficBySource,
  });
  const next = row(100, 19, "App Store search");
  expect(mergeAnalyticsDay(prior, next).trafficBySource).toEqual(next.trafficBySource);
  const partial = mergeAnalyticsDay(prior, row(100, 0, "App Store search"));
  // An undated legacy row without Discovery coverage cannot prove a zero.
  expect(partial).toMatchObject(prior);
  // An inconsistent incoming split must not become valid by coincidence after fallback.
  expect(mergeAnalyticsDay(prior, { ...next, pageViews: 0,
    trafficBySource: row(100, 25, "App Store search").trafficBySource,
  })).toMatchObject(prior);
  expect(mergeAnalyticsDay(prior, row(0, 30, "App referrer"))).toMatchObject(prior);
  expect(mergeAnalyticsDay(prior, { ...next, trafficBySource: undefined }).trafficBySource).toBeUndefined();
  expect(mergeAnalyticsDay({ ...prior, pageViews: 20 }, downloadOnly).trafficBySource).toBeUndefined();
});

test("Discovery revisions keep a dated traffic pair across refreshes in either order", () => {
  const day = "2026-06-02";
  const delivery = (processingDate: string, impressions: number, views: number) => parseAnalyticsGroups([{
    report: "App Store Discovery and Engagement Standard", processingDate, segments: [
      `Date,Event,Counts,Source Type\n${day},Impression,${impressions},App Store search\n${day},Page view,${views},App referrer`,
    ],
  }])[day];
  const original = delivery("2026-06-03", 100, 12);
  const latest = delivery("2026-06-04", 80, 0);
  for (const merged of [mergeAnalyticsDay(original, latest), mergeAnalyticsDay(latest, original)]) {
    expect(merged).toMatchObject({ impressions: 80, pageViews: 0, discoveryProcessed: "2026-06-04" });
    expect(merged.trafficBySource).toEqual({ "App Store search": { impressions: 80, pageViews: 0 } });
  }
  const viewsOnly = delivery("2026-06-05", 0, 9);
  expect(mergeAnalyticsDay(latest, viewsOnly)).toMatchObject(viewsOnly);
  for (const inc of [
    delivery("2026-06-06", 0, 0),
    { ...latest, discoveryProcessed: "9999-12-31" },
    { ...latest, discoveryProcessed: "2026-06-06", pageViews: -1 },
    { ...latest, discoveryProcessed: "2026-06-06", impressions: 81 },
  ]) expect(mergeAnalyticsDay(viewsOnly, inc)).toMatchObject(viewsOnly);
});

test("Discovery ties cannot restore disputed attribution through a later refresh", () => {
  const day = "2026-06-02";
  const delivery = (source: string, count = 80, processingDate = "2026-06-04") => ({
    report: "App Store Discovery and Engagement Standard", processingDate,
    segments: [`Date,Event,Counts,Source Type\n${day},Impression,${count},${source}`],
  });
  const search = delivery("App Store search"), web = delivery("Web referrer");
  const first = parseAnalyticsGroups([search])[day];
  const second = parseAnalyticsGroups([web])[day];
  const together = parseAnalyticsGroups([search, web])[day];
  const later = parseAnalyticsGroups([delivery("App Store browse", 63, "2026-06-05")])[day];
  const zero = parseAnalyticsGroups([delivery("Web referrer", 0, "2026-06-06")])[day];
  for (const [a, b] of [[first, second], [second, first], [first, together], [together, first]]) {
    const disputed = mergeAnalyticsDay(a, b);
    expect(disputed).toMatchObject({ impressions: 80, pageViews: 0, discoveryProcessed: "2026-06-04" });
    expect(disputed.trafficBySource).toBeUndefined();
    expect(mergeAnalyticsDay(disputed, a).trafficBySource).toBeUndefined();
    expect(mergeAnalyticsDay(disputed, zero).trafficBySource).toBeUndefined();
    expect(mergeAnalyticsDay(disputed, later)).toMatchObject(later);
  }
  const revised = parseAnalyticsGroups([delivery("Web referrer", 61)])[day];
  const earlier = parseAnalyticsGroups([delivery("App Store browse", 54, "2026-06-03")])[day];
  const joint = parseAnalyticsGroups([search, delivery("Web referrer", 61)])[day];
  const withDownloads = { ...earlier, downloads: 4, downloadsPending: undefined, bySource: { "App referrer": 4 } };
  expect(mergeAnalyticsDay(withDownloads, joint)).toMatchObject({
    impressions: 0, pageViews: 0, downloads: 4, bySource: withDownloads.bySource,
  });
  for (const [a, b] of [[first, revised], [revised, first], [joint, first], [earlier, joint]]) {
    const disputed = mergeAnalyticsDay(a, b);
    for (const replay of [zero, earlier, first, revised]) {
      for (const row of [mergeAnalyticsDay(disputed, replay), mergeAnalyticsDay(replay, disputed)]) {
        expect(row).toMatchObject({ impressions: 0, pageViews: 0, discoveryProcessed: "2026-06-04" });
        expect(row.trafficBySource).toBeUndefined();
        expect(row.discoveryReported).toBeUndefined();
        expect(mergeAnalyticsDay(row, later)).toMatchObject(later);
      }
    }
  }
});

test("a disputed Discovery day has no confirmed firsts until Downloads covers that exact date", () => {
  const day = "2026-06-01", processingDate = "2026-06-03";
  const discovery = (n: number) => ({
    report: "App Store Discovery and Engagement Standard", processingDate,
    segments: [`Date,Event,Counts,Source Type\n${day},Impression,${n},App Store search`],
  });
  const firsts = (date: string, n: number) => ({
    report: "App Downloads Standard", processingDate,
    segments: [`Date,Download Type,Counts,Source Type\n${date},First-time download,${n},App Store search`],
  });
  const partial = (n: number) => parseAnalyticsGroups([discovery(n), firsts("2026-06-02", 2)])[day];
  const a = partial(5), b = partial(7);
  const together = parseAnalyticsGroups([discovery(5), discovery(7), firsts("2026-06-02", 2)])[day];
  for (const merged of [together, mergeAnalyticsDay(a, b), mergeAnalyticsDay(b, a)]) {
    expect(merged.downloadsPending).toBe(true);
    expect(mergeAnalyticsDay(merged, a).downloadsPending).toBe(true);
    for (const n of [0, 3]) {
      const confirmed = parseAnalyticsGroups([firsts(day, n)])[day];
      for (const resolved of [mergeAnalyticsDay(merged, confirmed), mergeAnalyticsDay(confirmed, merged)]) {
        expect(resolved.downloadsPending).toBeFalsy();
        expect(resolved.downloads).toEqual(n);
        expect(resolved.downloadsProcessed).toBe(processingDate);
      }
    }
  }
});

function memStore() {
  const fs = new Map<string, any>();
  return {
    fs,
    ...makeStore({
      get: async (p) => fs.has(p) ? { value: fs.get(p), sha: "test" } : null,
      put: async (p, value) => { fs.set(p, value); },
    }),
    readJson: vi.fn(async (p: string, fb: any) => (fs.has(p) ? fs.get(p) : fb)),
    writeJson: vi.fn(async (p: string, v: any, _message: string, merge?: (prev: any, incoming: any) => any) => {
      fs.set(p, merge ? merge(fs.get(p) ?? null, v) : v);
    }),
    upsertDailyArray: vi.fn(async (p: string, rows: any[]) => {
      const cur = fs.get(p) ?? [];
      const m = new Map(cur.map((r: any) => [r.day, r]));
      for (const r of rows) m.set(r.day, r);
      fs.set(p, [...m.values()]);
    }),
  };
}

const okDeps = (over: any = {}) => ({
  discoverApps: async () => [{ appId: "1", name: "A", bundleId: "b", sku: "s", firstSeen: "2026-05-18", hidden: false, archived: false, releases: [] }],
  collectSales: async () => ({ "1": [{ day: "2026-05-18", byCountry: { DE: 5 }, total: 5, redownloads: 0, proceedsUsd: 0 }] }),
  collectAnalytics: async () => ({}),
  collectReviews: async () => [],
  collectRatings: async () => ({ day: "2026-05-18", byCountry: {}, avg: 0, count: 0 }),
  collectKeywords: async () => ({ rows: [] }),
  runIntelligence: async () => ({ generatedAt: "2026-05-18", apps: {} }),
  ...over,
});

test.each([
  ["2026-07-01", "2026-06-30", undefined, "improving"],
  ["2027-01-01", "2026-12-31", undefined, "improving"],
  ["2026-07-01", "2026-06-30", "2026-07-01", "baseline"],
])("insights compare active watches on %s with %s after cutoff %s", async (day, prior, countFrom, trend) => {
  const store = memStore();
  const watch = { term: "converter", country: "us" };
  const path = (date: string) => `data/1/keywords/${date.slice(0, 7)}.json`;
  store.fs.set("data/config.json", { apps: {
    "1": { hidden: false, archived: false, keywords: [watch, { term: "waiting", country: "us" }], countFrom },
  } });
  store.fs.set(path(prior), [
    { ...watch, day: prior, rank: 14 },
    { ...watch, day, rank: 22 },
    { ...watch, day: prior, term: "waiting", rank: 15 },
  ]);
  store.fs.set(path(day), [
    { ...watch, day, rank: 10 },
    { ...watch, day, country: "ca", rank: 11 },
    { ...watch, day, term: "removed", rank: 17 },
  ]);

  await runDailyCollection({ day, store, deps: okDeps({ runIntelligence }) });
  expect(store.fs.get("data/insights.json").apps["1"].opportunities)
    .toEqual([{ ...watch, rank: 10, trend, day, ...(countFrom ? {} : { previous: { day: prior, rank: 14 } }) }]);
});

test("insights skip keyword files for apps without watches", async () => {
  const store = memStore();
  await runDailyCollection({ day: "2026-07-01", store, deps: okDeps() });
  expect(store.readJson.mock.calls.filter(([path]) => path.includes("/keywords/"))).toEqual([]);
});

test("a refresh updates just the matching date, term, and storefront", async () => {
  const store = memStore();
  const day = "2026-05-18";
  const ranks = [
    { day, term: "sound meter", country: "us", rank: 9 },
    { day, term: "sound meter", country: "ca", rank: 17 },
    { day, term: "decibel", country: "us", rank: null },
  ];
  for (const rows of [ranks, [{ ...ranks[0], rank: 8 }]]) {
    const status = await runDailyCollection({ day, store, deps: okDeps({ collectKeywords: async () => ({ rows, error: "HTTP 429" }) }) });
    expect(status.perApp["1"].keywords).toMatchObject({ ok: false, rows: rows.length, error: "HTTP 429" });
  }
  const saved = store.fs.get("data/1/keywords/2026-05.json");
  expect(saved).toHaveLength(3);
  expect(saved).toEqual(expect.arrayContaining([{ ...ranks[0], rank: 8 }, ranks[1], ranks[2]]));
});

test("intelligence reads each month once on a 31st after a shorter month", async () => {
  const store = memStore();
  store.fs.set("data/1/analytics/2026-04.json", [{ day: "2026-04-30", downloads: 2 }]);
  store.fs.set("data/1/analytics/2026-05.json", [
    { day: "2026-05-26", downloads: 0, discoveryReported: true },
    { day: "2026-05-27", downloads: 0, downloadsProcessed: "2026-06-01" },
    { day: "2026-05-28", downloads: 0, downloadsProcessed: "2026-05-29" },
    { day: "2026-05-30", downloads: 0, downloadsPending: true },
    { day: "2026-05-31", downloads: 3 },
  ]);
  const runIntelligence = vi.fn(async (input: { day: string; apps: { downloads: unknown[] }[] }) => ({ generatedAt: input.day, apps: {} }));
  await runDailyCollection({ day: "2026-05-31", store, deps: okDeps({ runIntelligence }) });
  expect(runIntelligence.mock.calls[0][0].apps[0].downloads).toEqual([
    { day: "2026-04-30", value: 2 }, { day: "2026-05-28", value: 0 }, { day: "2026-05-31", value: 3 },
  ]);
});

function yearEndStore(november: number, countFrom?: string) {
  const store = memStore();
  const report = (day: string, downloads: number) => ({
    day, downloads, downloadsProcessed: day, bySource: { "App Store search": downloads },
    impressions: 0, pageViews: 0,
  });
  store.fs.set("data/config.json", { apps: {
    "1": { hidden: false, archived: false, keywords: [], countFrom },
  } });
  const prior = ["04", "11", "18", "25"].map(d => report("2026-11-" + d, november));
  const recent = ["02", "09", "16", "23"].map(d => report("2026-12-" + d, 10));
  // The rolling files overlap. Only each month's own reports are authoritative.
  store.fs.set("data/1/analytics/2026-11.json", [...prior, ...recent]);
  store.fs.set("data/1/analytics/2026-12.json", [
    prior[3], ...recent, report("2026-12-30", 1),
    { ...report("2026-12-31", 0), downloadsPending: true },
  ]);
  store.fs.set("data/1/analytics/2027-01.json", [
    { ...report("2027-01-01", 0), downloadsProcessed: "2027-01-02" },
  ]);
  return store;
}

test("the Berlin new year alone cannot trigger a download drop for December 30", async () => {
  const store = yearEndStore(1);
  for (const day of ["2026-12-31", "2027-01-01"]) {
    store.readJson.mockClear();
    await runDailyCollection({ day, store, appIds: [], deps: okDeps({ runIntelligence }) });
    const saved = store.fs.get("data/insights.json");
    expect(saved.generatedAt).toBe(day);
    expect(saved.apps["1"].anomaly).toBeNull();
    const paths = store.readJson.mock.calls.map(([p]) => p).filter(p => p.includes("/analytics/"));
    expect(paths.filter(p => p.endsWith("2026-11.json"))).toHaveLength(1);
    expect(paths).toHaveLength(day === "2026-12-31" ? 2 : 3);
  }
  expect(store.fs.get("data/insights.json").apps["1"].previousMonth).toMatchObject({
    end: "2026-12-31", through: "2026-12-30", downloads: 41, reported: 5, days: 31,
    sources: { search: 41, browse: 0, app: 0, web: 0, other: 0 },
  });
  expect(store.fs.get("data/insights.json").apps["1"].forecast).toMatchObject({
    soFar: 0, reportedThrough: null, reportedDays: 0,
  });
});

test.each([
  [undefined, 8], ["2026-11-18", 6], ["2026-12-01", 4],
] as const)("a real December drop keeps its weekday sources in January after cutoff %s", async (countFrom, n) => {
  const store = yearEndStore(10, countFrom);
  await runDailyCollection({ day: "2027-01-01", store, appIds: [], deps: okDeps({ runIntelligence }) });
  const app = (await readInsights(store)).apps["1"];
  expect(app.anomaly).toMatchObject({ day: "2026-12-30", direction: "drop", weekdayCount: n, baseline: 10 });
  expect(app.dailySources).toContain("Search 10 → 1");
  if (countFrom === "2026-12-01")
    expect(store.readJson.mock.calls.some(([p]) => p.endsWith("/analytics/2026-11.json"))).toBe(false);
});

test("an unreadable extra month suppresses only that app's anomaly until the next successful read", async () => {
  const store = yearEndStore(10);
  const [app] = await okDeps().discoverApps();
  const deps = okDeps({ runIntelligence, discoverApps: async () => [app, { ...app, appId: "2" }] });
  const request = { day: "2027-01-01", store, appIds: [], deps };
  let outage = true;
  store.readJson.mockImplementation(async (path, fallback) => {
    if (outage && path === "data/1/analytics/2026-11.json") throw Error("offline");
    return store.fs.get(path) ?? fallback;
  });
  const failed = await runDailyCollection(request);
  expect(failed.perApp["1"].intelligence.ok).toBe(false);
  expect(failed.perApp["2"].intelligence.ok).toBe(true);
  const saved = store.fs.get("data/insights.json");
  expect(saved.apps["1"].anomaly).toBeNull();
  expect(saved.apps["1"].forecast.reportedThrough).toBeNull();
  outage = false;
  const recovered = await runDailyCollection(request);
  expect(recovered.perApp["1"].intelligence.ok).toBe(true);
  expect(store.fs.get("data/insights.json").apps["1"].anomaly.weekdayCount).toBe(8);
});

test("a dated January zero advances the anomaly window without reading November", async () => {
  const store = yearEndStore(1);
  await runDailyCollection({ day: "2027-01-02", store, appIds: [], deps: okDeps({ runIntelligence }) });
  const app = store.fs.get("data/insights.json").apps["1"];
  expect(app.forecast).toMatchObject({ reportedThrough: "2027-01-01", reportedDays: 1 });
  expect(store.readJson.mock.calls.some(([p]) => p.endsWith("/analytics/2026-11.json"))).toBe(false);
});

test("runDailyCollection writes per-app data + insights + run-status, isolating failures", async () => {
  const store = memStore();
  const status = await runDailyCollection({
    day: "2026-05-18",
    store: store as any,
    deps: okDeps({ collectAnalytics: async () => { throw new Error("analytics down"); } }),
  });
  expect(store.fs.get("data/1/sales/2026-05.json")[0].total).toBe(5);
  expect(store.fs.get("data/insights.json").generatedAt).toBe("2026-05-18");
  expect(status.perApp["1"].analytics.ok).toBe(false);
  expect(status.perApp["1"].sales.ok).toBe(true);
});

test("a retry merges concurrent marks and keeps the more recent result for each source", async () => {
  const store = memStore();
  const at = "2099-01-01T00:00:00.000Z";
  store.writeJson.mockImplementation(async (p, value, _message, merge) => {
    if (p !== "data/run-status.json") return;
    const concurrent = {
      lastRun: at, lastSuccess: "", activeAppIds: ["1", "2"],
      perApp: { "1": { reviews: { at, ok: false } }, "2": { analytics: { at, ok: true } } },
    };
    store.fs.set(p, merge ? merge(concurrent, value) : value);
  });
  const status = await runDailyCollection({ day: "2026-05-18", store, deps: okDeps() });
  expect(status).toEqual(store.fs.get("data/run-status.json"));
  expect(status.perApp["2"].analytics.ok).toBe(true);
  expect(status.perApp["1"].reviews.ok).toBe(false);
  expect(status.perApp["1"].sales.ok).toBe(true);
  expect(status.lastSuccess).toBe("");
  expect(status.lastRun).toBe(at);
  expect(status.activeAppIds).toEqual(["1", "2"]);
});

test("a failed run-status save is reported instead of returning an unpersisted success", async () => {
  const store = memStore();
  store.writeJson.mockImplementation(async (p, value) => {
    if (p === "data/run-status.json") throw new Error("status write failed");
    store.fs.set(p, value);
  });
  await expect(runDailyCollection({ day: "2026-05-18", store, deps: okDeps() }))
    .rejects.toThrow("status write failed");
  expect(store.fs.has("data/1/sales/2026-05.json")).toBe(true);
});

test("a fully clean run stamps lastSuccess", async () => {
  const store = memStore();
  const status = await runDailyCollection({ day: "2026-05-18", store: store as any, deps: okDeps() });
  expect(status.lastSuccess).not.toBe("");
  expect(Number.isNaN(Date.parse(status.lastSuccess))).toBe(false);
});

test("retired app failures stay available for history but cannot block a clean current refresh", async () => {
  const store = memStore();
  const cronAttempts = { "1": "2026-05-18T09:00:00Z" };
  store.fs.set("data/run-status.json", {
    lastRun: "", lastSuccess: "", cronAttempts,
    perApp: { retired: { analytics: { ok: false, at: "2026-05-01T00:00:00Z" } } },
  });
  const status = await runDailyCollection({ day: "2026-05-18", store, deps: okDeps() });
  expect(status.lastSuccess).not.toBe("");
  expect(status.perApp.retired.analytics.ok).toBe(false);
  expect(status.activeAppIds).toEqual(["1"]);
  expect(status.cronAttempts).toEqual(cronAttempts);
});

test("archiving between planning and collection skips stale requests without losing history", async () => {
  const store = memStore();
  const old = { analytics: { ok: false, at: "2026-05-01T00:00:00Z" } };
  store.fs.set("data/run-status.json", { perApp: { "1": old }, activeAppIds: ["1"] });
  store.fs.set("data/config.json", { apps: { "1": { archived: true, hidden: false, keywords: [] } } });
  const deps = okDeps({
    collectSales: vi.fn(async () => ({})),
    collectAnalytics: vi.fn(async () => ({})),
    runIntelligence: vi.fn(runIntelligence),
  });
  const input = { day: "2026-05-18", store, deps, appIds: ["1"] };
  const archived = await runDailyCollection(input);
  expect(archived.activeAppIds).toEqual([]);
  expect(archived.perApp["1"]).toEqual(old);
  expect(archived.lastSuccess).toBeTruthy();
  expect(deps.collectSales).not.toHaveBeenCalled();
  expect(deps.collectAnalytics).not.toHaveBeenCalled();
  expect(store.fs.has("data/1/meta.json")).toBe(false);
  expect(store.fs.get("data/insights.json").apps).toEqual({});

  store.fs.set("data/config.json", { apps: { "1": { archived: false, hidden: true, keywords: [] } } });
  const restored = await runDailyCollection(input);
  expect(restored.activeAppIds).toEqual(["1"]);
  expect(deps.collectAnalytics).toHaveBeenCalledOnce();
});

test("any collector failure leaves lastSuccess empty (silent-failure watch)", async () => {
  const store = memStore();
  const status = await runDailyCollection({
    day: "2026-05-18", store: store as any,
    deps: okDeps({ collectAnalytics: async () => { throw new Error("x"); } }),
  });
  expect(status.lastSuccess).toBe("");
});

test("one app's analytics failure does not affect another app", async () => {
  const store = memStore();
  const status = await runDailyCollection({
    day: "2026-05-18", store: store as any,
    deps: okDeps({
      discoverApps: async () => [
        { appId: "1", name: "A", bundleId: "b", sku: "s", firstSeen: "2026-05-18", hidden: false, archived: false, releases: [] },
        { appId: "2", name: "B", bundleId: "b2", sku: "s2", firstSeen: "2026-05-18", hidden: false, archived: false, releases: [] },
      ],
      collectSales: async () => ({
        "1": [{ day: "2026-05-18", byCountry: {}, total: 1, redownloads: 0, proceedsUsd: 0 }],
        "2": [{ day: "2026-05-18", byCountry: {}, total: 2, redownloads: 0, proceedsUsd: 0 }],
      }),
      collectAnalytics: async (id: string) => { if (id === "1") throw new Error("a1 down"); return {}; },
    }),
  });
  expect(store.fs.get("data/2/sales/2026-05.json")[0].total).toBe(2);
  expect(status.perApp["1"].analytics.ok).toBe(false);
  expect(status.perApp["2"].analytics.ok).toBe(true);
  expect(status.perApp["2"].sales.ok).toBe(true);
});

test("analytics rolling-window rows are filed by their OWN month, not all into today's month file", async () => {
  // Apple's analytics report is a rolling multi-day window; on 06-02 it still includes late-May days.
  // Each row must land in its own month file (like sales) so a day never duplicates across months.
  const store = memStore();
  const a = (day: string, downloads: number) => ({ day, impressions: 0, pageViews: 0, downloads, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {} });
  await runDailyCollection({
    day: "2026-06-02", store: store as any,
    deps: okDeps({
      collectAnalytics: async () => ({
        "2026-05-31": a("2026-05-31", 7),
        "2026-06-01": a("2026-06-01", 3),
        "2026-06-02": a("2026-06-02", 1),
      }),
    }),
  });
  expect(store.fs.has("data/1/analytics/2026-05.json")).toBe(true);
  expect(store.fs.get("data/1/analytics/2026-05.json").map((r: any) => r.day)).toEqual(["2026-05-31"]);
  expect(store.fs.get("data/1/analytics/2026-06.json").map((r: any) => r.day)).toEqual(["2026-06-01", "2026-06-02"]);
});

test("runIntelligence failure is isolated, recorded, and blocks lastSuccess", async () => {
  const store = memStore();
  const status = await runDailyCollection({
    day: "2026-05-18", store: store as any,
    deps: okDeps({ runIntelligence: async () => { throw new Error("intel boom"); } }),
  });
  expect(status.perApp["1"].intelligence.ok).toBe(false);
  expect(status.lastSuccess).toBe("");
  expect(store.fs.has("data/insights.json")).toBe(false);
});

// A transient GitHub Contents API error (5xx / 403 rate-limit / exhausted-409) makes
// the store WRITE throw, not just the collector. Those writes must be isolated too —
// otherwise one app's failed write rejects Promise.all and 500s the entire cron run.
// This reproduces the production "HTTP 500 (empty body)" failures.
test("a store write failure is isolated and does not crash the whole run", async () => {
  const store = memStore();
  const realUpsert = store.upsertDailyArray;
  store.upsertDailyArray = vi.fn(async (p: string, rows: any[]) => {
    if (p.includes("/analytics/")) throw new Error("GH PUT 500 analytics");
    return realUpsert(p, rows);
  });
  const aDay = { day: "2026-05-18", impressions: 10, pageViews: 5, downloads: 2, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {} };
  const status = await runDailyCollection({
    day: "2026-05-18", store: store as any,
    deps: okDeps({ collectAnalytics: async () => ({ "2026-05-18": aDay }) }),
  });
  // The run completed instead of throwing; the failed write is recorded; unrelated
  // per-app data still persisted; a write failure keeps lastSuccess empty.
  expect(status.perApp["1"].analytics.ok).toBe(false);
  expect(store.fs.get("data/1/sales/2026-05.json")[0].total).toBe(5);
  expect(status.lastSuccess).toBe("");
});

// The cron round-robin + the refresh's per-app phases collect only a SUBSET of apps per
// invocation (so a single run stays under Vercel's 60s cap). `appIds` restricts the per-app
// work to that batch; `intelligence: false` defers the cross-app insights pass.
test("appIds restricts per-app collection to the batch; intelligence:false skips insights", async () => {
  const store = memStore();
  const status = await runDailyCollection({
    day: "2026-05-18", store: store as any,
    appIds: ["2"], intelligence: false,
    deps: okDeps({
      discoverApps: async () => [
        { appId: "1", name: "A", bundleId: "b", sku: "s", firstSeen: "2026-05-18", hidden: false, archived: false, releases: [] },
        { appId: "2", name: "B", bundleId: "b2", sku: "s2", firstSeen: "2026-05-18", hidden: false, archived: false, releases: [] },
      ],
      collectSales: async () => ({
        "1": [{ day: "2026-05-18", byCountry: {}, total: 1, redownloads: 0, proceedsUsd: 0 }],
        "2": [{ day: "2026-05-18", byCountry: {}, total: 2, redownloads: 0, proceedsUsd: 0 }],
      }),
    }),
  });
  expect(store.fs.get("data/2/sales/2026-05.json")[0].total).toBe(2);
  expect(store.fs.has("data/1/sales/2026-05.json")).toBe(false); // app 1 not in this batch
  expect(store.fs.has("data/insights.json")).toBe(false);        // intelligence deferred
  expect(status.perApp["2"].sales.ok).toBe(true);
  expect(status.perApp["1"]).toBeUndefined();
});

// A batch run persists its marks; a later finish pass (appIds: []) runs intelligence over ALL
// apps from the store and MERGES status — it must not blank the earlier batch's marks.
test("finish pass writes insights from store + merges status without re-collecting per-app", async () => {
  const store = memStore();
  await runDailyCollection({ day: "2026-05-18", store: store as any, appIds: ["1"], intelligence: false, deps: okDeps() });
  expect(store.fs.has("data/insights.json")).toBe(false);

  const status = await runDailyCollection({ day: "2026-05-18", store: store as any, appIds: [], intelligence: true, deps: okDeps() });
  expect(store.fs.get("data/insights.json").generatedAt).toBe("2026-05-18");
  expect(status.perApp["1"]?.sales?.ok).toBe(true); // earlier batch's mark survived the merge
});

// The sales collector now returns the whole trailing window (day-5…day-1) per app, so a day that
// wasn't the newest at any run (a refund posted days after the sale) is still written. Every day
// must land in ITS OWN month file, and the status must count the days, not "1 row".
test("writes every sales day the window returns, each into its own month file", async () => {
  const store = memStore();
  const status = await runDailyCollection({
    day: "2026-08-02", store: store as any,
    deps: okDeps({
      collectSales: async () => ({
        "1": [
          { day: "2026-07-30", byCountry: { US: 1 }, total: 1, redownloads: 0, proceedsUsd: 4.24, proceedsByCcy: { USD: 4.24 }, proceedsEur: 3.71 },
          { day: "2026-07-31", byCountry: {}, total: 0, redownloads: 0, proceedsUsd: -4.24, proceedsByCcy: { USD: -4.24 }, proceedsEur: -3.71 },
          { day: "2026-08-01", byCountry: { DE: 2 }, total: 2, redownloads: 0, proceedsUsd: 0, proceedsByCcy: {} },
        ],
      }),
    }),
  });
  expect(store.fs.get("data/1/sales/2026-07.json").map((r: any) => [r.day, r.proceedsEur])).toEqual([
    ["2026-07-30", 3.71], ["2026-07-31", -3.71],
  ]);
  expect(store.fs.get("data/1/sales/2026-08.json").map((r: any) => r.day)).toEqual(["2026-08-01"]);
  expect(status.perApp["1"].sales).toMatchObject({ ok: true, rows: 3 });
});

// 2026-07-15 outage: a GitHub 502 "Unicorn" HTML error page (~55 kB, inline base64 image)
// was recorded VERBATIM as intelligence.error for all 22 apps → run-status.json grew past
// GitHub's 1 MB Contents-API limit → every read returned empty content → every page 500'd
// and run-status froze. Errors recorded into run-status must be bounded.
test("recorded errors are truncated so run-status can never balloon past the 1MB read limit", async () => {
  const store = memStore();
  const huge = "GH GET 502 data/x.json: " + "<html>".repeat(10_000); // ~60 kB, like the real 502 page
  const status = await runDailyCollection({
    day: "2026-05-18", store: store as any,
    deps: okDeps({ runIntelligence: async () => { throw new Error(huge); } }),
  });
  const err = status.perApp["1"].intelligence.error!;
  expect(err.length).toBeLessThan(700);
  expect(err).toContain("GH GET 502");
});

// Intelligence success previously recorded NO mark, so a stale failed mark (with its giant
// error string) survived every later successful run via the status merge — forever.
test("a successful intelligence pass marks intelligence ok and clears a stale failure", async () => {
  const store = memStore();
  store.fs.set("data/run-status.json", {
    lastRun: "2026-05-17T00:00:00Z", lastSuccess: "",
    perApp: { "1": { intelligence: { ok: false, at: "2026-05-17T00:00:00Z", error: "old giant error" } } },
  });
  const status = await runDailyCollection({ day: "2026-05-18", store: store as any, deps: okDeps() });
  expect(status.perApp["1"].intelligence.ok).toBe(true);
  expect(status.perApp["1"].intelligence.error).toBeUndefined();
  const persisted = store.fs.get("data/run-status.json");
  expect(persisted.perApp["1"].intelligence.ok).toBe(true);
});

// Meta had the same stale-failure bug as intelligence: success recorded no mark, so a
// transient 409 failure mark from weeks ago survived every later merge and kept
// lastSuccess permanently empty.
test("a successful meta write marks meta ok and clears a stale failure", async () => {
  const store = memStore();
  store.fs.set("data/run-status.json", {
    lastRun: "2026-05-17T00:00:00Z", lastSuccess: "",
    perApp: { "1": { meta: { ok: false, at: "2026-05-17T00:00:00Z", error: "GH PUT 409 stale" } } },
  });
  const status = await runDailyCollection({ day: "2026-05-18", store: store as any, deps: okDeps() });
  expect(status.perApp["1"].meta.ok).toBe(true);
  const persisted = store.fs.get("data/run-status.json");
  expect(persisted.perApp["1"].meta.ok).toBe(true);
  expect(persisted.lastSuccess).not.toBe("");
});

// App transfer: an app taken over from another developer counts only from the acceptance day
// (config countFrom). Apple's rolling analytics window, the trailing sales window and the full
// review history all reach back before that day; none of it may be written for that app, while
// an app without countFrom keeps every row exactly as before.
test("countFrom: nothing dated before an app's cutoff is written, other apps are untouched", async () => {
  const store = memStore();
  store.fs.set("data/config.json", { apps: { "1": { hidden: false, archived: false, keywords: [], countFrom: "2026-11-01" } } });
  const a = (day: string, downloads: number) => ({ day, impressions: 9, pageViews: 4, downloads, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: { search: downloads } });
  const s = (day: string, total: number) => ({ day, byCountry: { US: total }, total, redownloads: 0, proceedsUsd: 1, proceedsEur: 1 });
  const rv = (id: string, createdDate: string) => ({ id, rating: 5, title: "t", body: "b", reviewer: "r", territory: "USA", createdDate, responded: false });
  const twoApps = [
    { appId: "1", name: "Transferred", bundleId: "b1", sku: "s1", firstSeen: "2026-11-01", hidden: false, archived: false, releases: [] },
    { appId: "2", name: "Own", bundleId: "b2", sku: "s2", firstSeen: "2026-05-18", hidden: false, archived: false, releases: [] },
  ];
  const runIntelligence = vi.fn(async () => ({ generatedAt: "2026-11-02", apps: {} }));
  const status = await runDailyCollection({
    day: "2026-11-02", store: store as any,
    deps: okDeps({
      discoverApps: async () => twoApps,
      collectSales: async () => ({
        "1": [s("2026-10-30", 3), s("2026-10-31", 4), s("2026-11-01", 5)],
        "2": [s("2026-10-31", 6), s("2026-11-01", 7)],
      }),
      collectAnalytics: async () => ({ "2026-10-18": a("2026-10-18", 40), "2026-10-31": a("2026-10-31", 2), "2026-11-01": a("2026-11-01", 1) }),
      collectReviews: async () => [rv("old", "2026-09-12T10:00:00-07:00"), rv("new", "2026-11-01T09:00:00-07:00")],
      collectRatings: async (_id: string, d: string) => ({ day: d, byCountry: {}, avg: 4.5, count: 10 }),
      collectKeywords: async () => ({ rows: [{ day: "2026-10-31", term: "x", country: "us", rank: 3 }, { day: "2026-11-02", term: "x", country: "us", rank: 2 }] }),
      runIntelligence,
    }),
  });
  // Transferred app: no October file of any kind, only the cutoff day onward.
  expect(store.fs.has("data/1/sales/2026-10.json")).toBe(false);
  expect(store.fs.has("data/1/analytics/2026-10.json")).toBe(false);
  expect(store.fs.has("data/1/keywords/2026-10.json")).toBe(false);
  expect(store.fs.get("data/1/sales/2026-11.json").map((r: any) => r.day)).toEqual(["2026-11-01"]);
  expect(store.fs.get("data/1/analytics/2026-11.json").map((r: any) => r.day)).toEqual(["2026-11-01"]);
  expect(store.fs.get("data/1/reviews.json").map((r: any) => r.id)).toEqual(["new"]);
  expect(store.fs.get("data/1/ratings/2026-11.json").map((r: any) => r.day)).toEqual(["2026-11-02"]);
  expect(store.fs.get("data/1/keywords/2026-11.json").map((r: any) => r.day)).toEqual(["2026-11-02"]);
  expect(status.perApp["1"].sales).toMatchObject({ ok: true, rows: 1 });
  expect(status.perApp["1"].analytics).toMatchObject({ ok: true, rows: 1 });
  // App without countFrom: every row written exactly as collected.
  expect(store.fs.get("data/2/sales/2026-10.json").map((r: any) => r.day)).toEqual(["2026-10-31"]);
  expect(store.fs.get("data/2/analytics/2026-10.json").map((r: any) => r.day)).toEqual(["2026-10-18", "2026-10-31"]);
  expect(store.fs.get("data/2/reviews.json").map((r: any) => r.id)).toEqual(["old", "new"]);
  // Intelligence inputs (anomaly, funnel, forecast) see only the transferred app's own days.
  const inputs = (runIntelligence.mock.calls[0] as any)[0].apps;
  expect(inputs.find((x: any) => x.appId === "1").downloads.map((p: any) => p.day)).toEqual(["2026-11-01"]);
  expect(inputs.find((x: any) => x.appId === "2").downloads.map((p: any) => p.day)).toEqual(["2026-10-18", "2026-10-31", "2026-11-01"]);
});

test("countFrom: an invalid value stops the collection before anything is written", async () => {
  const store = memStore();
  store.fs.set("data/config.json", { apps: { "1": { hidden: false, archived: false, keywords: [], countFrom: "2026-11-1" } } });
  await expect(runDailyCollection({ day: "2026-11-02", store: store as any, deps: okDeps() })).rejects.toThrow(/apps\.1\.countFrom/);
  expect(store.writeJson).not.toHaveBeenCalled();
  expect(store.upsertDailyArray).not.toHaveBeenCalled();
});

test("countFrom: intelligence ignores pre-cutoff rows already sitting in the store", async () => {
  const store = memStore();
  store.fs.set("data/config.json", { apps: { "1": { hidden: false, archived: false, keywords: [], countFrom: "2026-11-01" } } });
  const a = (day: string, downloads: number) => ({ day, impressions: 0, pageViews: 0, downloads, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {} });
  store.fs.set("data/1/analytics/2026-10.json", [a("2026-10-30", 50), a("2026-10-31", 60)]);
  store.fs.set("data/1/analytics/2026-11.json", [a("2026-11-01", 2)]);
  store.fs.set("data/1/reviews.json", [{ id: "old", rating: 1, title: "", body: "", reviewer: "", territory: "USA", createdDate: "2026-10-02T00:00:00-07:00", responded: false }]);
  const runIntelligence = vi.fn(async () => ({ generatedAt: "2026-11-02", apps: {} }));
  await runDailyCollection({
    day: "2026-11-02", store: store as any,
    deps: okDeps({
      collectSales: async () => ({}),
      collectReviews: async () => [{ id: "new", rating: 5, title: "", body: "", reviewer: "", territory: "USA", createdDate: "2026-11-01T12:00:00-07:00", responded: false }],
      collectRatings: async (_id: string, d: string) => ({ day: d, byCountry: {}, avg: 0, count: 0 }),
      runIntelligence,
    }),
  });
  const input = (runIntelligence.mock.calls[0] as any)[0].apps[0];
  expect(input.downloads).toEqual([{ day: "2026-11-01", value: 2 }]);
  // A review merge rewrites reviews.json; a stale pre-cutoff review must not survive it.
  expect(store.fs.get("data/1/reviews.json").map((r: any) => r.id)).toEqual(["new"]);
});

test("failed review collection keeps the last snapshot, a verified empty one archives it", async () => {
  const store = memStore();
  const day = "2026-05-18";
  const review = { id: "present", createdDate: day, rating: 2, responded: false };
  store.fs.set("data/1/reviews.json", [review]);
  await runDailyCollection({ day, store, deps: okDeps({ collectReviews: async () => { throw new Error("truncated"); } }) });
  expect(store.fs.get("data/1/reviews.json")).toEqual([review]);
  expect(store.fs.get("data/run-status.json").perApp["1"].reviews.ok).toBe(false);
  await runDailyCollection({ day, store, deps: okDeps() });
  expect(store.fs.get("data/1/reviews.json")).toEqual([{ ...review, archived: true }]);
  expect(store.fs.get("data/run-status.json").perApp["1"].reviews).toMatchObject({ ok: true, rows: 0 });
});

test("a batch across Berlin midnight saves each watched term in the month it was observed", async () => {
  const store = memStore();
  const day = "2026-12-31";
  const rows = [
    { day, term: "converter", country: "us", rank: 12 },
    { day: "2027-01-01", term: "price", country: "de", rank: 7 },
  ];
  const status = await runDailyCollection({ day, store, deps: okDeps({ collectKeywords: async () => ({ rows }) }) });
  expect(status.perApp["1"].keywords).toMatchObject({ ok: true, rows: 2 });
  expect(store.fs.get("data/1/keywords/2026-12.json")).toEqual([rows[0]]);
  expect(store.fs.get("data/1/keywords/2027-01.json")).toEqual([rows[1]]);
});

test("a delayed sync never replaces a newer search on the same day", async () => {
  const day = "2026-12-31";
  const store = memStore();
  const point = { day, term: "converter", country: "us", rank: 12, checkedAt: day + "T09:00:00.000Z" };
  const path = "data/1/keywords/2026-12.json";
  store.fs.set(path, [point]);
  for (const hour of ["07", "10"]) {
    const older = { ...point, checkedAt: day + "T" + hour + ":00:00.000Z", rank: 2 };
    await runDailyCollection({ day, store, deps: okDeps({ collectKeywords: async () => ({ rows: [older] }) }) });
    expect(store.fs.get(path)).toEqual([hour === "07" ? point : older]);
  }
});
