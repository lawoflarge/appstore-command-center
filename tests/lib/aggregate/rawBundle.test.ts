import { test, expect } from "vitest";
import { loadRawBundle } from "@/lib/aggregate/rawBundle";
import { buildSeries } from "@/lib/aggregate/series";
import type { ChartCard } from "@/lib/dashboards/types";
import { makeStore } from "@/lib/store/store";

test("the default dashboard includes the first tracked month and sends only chart fields", async () => {
  const store = makeStore({
    get: async () => null, put: async () => {},
    snapshot: async () => new Map<string, unknown>([
      ["data/1/meta.json", { name: "App", firstSeen: "2026-03-15" }],
      ["data/1/sales/2026-03.json", [{
        day: "2026-03-16", total: 2, redownloads: 0, proceedsUsd: 4, byCountry: { CA: 2 },
        collectedAt: "2026-03-18", proceedsByCcy: { USD: 4 },
      }]],
      ["data/1/analytics/2026-03.json", [{ day: "2026-03-16", downloads: 2 }]],
      ["data/1/ratings/2026-03.json", [{ day: "2026-03-16", avg: 4, count: 5, byCountry: { CA: {} } }]],
      ["data/1/reviews.json", [{
        id: "a", createdDate: "2026-03-16", responded: false, reviewer: "User", body: "Review",
      }, {
        id: "gone", createdDate: "2026-03-16", responded: true, archived: true,
      }]],
    ]),
  }, { cacheReads: true });
  const raw = await loadRawBundle(store, ["1"], "2026-12-16");
  expect(raw.analytics["1"].map(r => r.downloads)).toEqual([2]);
  expect(raw.sales["1"]).toEqual([{
    day: "2026-03-16", total: 2, redownloads: 0, proceedsUsd: 4, byCountry: { CA: 2 },
  }]);
  expect(raw.reviews["1"]).toEqual([{ id: "a", createdDate: "2026-03-16", responded: false }]);
  expect(raw.ratings["1"]).toEqual([{ day: "2026-03-16", avg: 4, count: 5 }]);
});

test("chart payloads omit the Search country maps and preserve the shared Insights snapshot", async () => {
  const day = {
    day: "2026-03-16", impressions: 9, pageViews: 4, downloads: 2,
    sessions: 1, activeDevices: 1, deletions: 0, crashes: 0,
    discoveryReported: true, discoveryProcessed: "2026-03-18", downloadsProcessed: "2026-03-17",
    trafficBySource: { "App Store search": { impressions: 9, pageViews: 4 } },
    bySource: { "App Store search": 2 }, searchDownloadPages: { list: 1, product: 1, other: 0 },
  };
  const pending = { day: "2026-03-17", downloads: 0, downloadsPending: true };
  const stored = [
    { ...day, searchDiscoveryByCountry: { US: { impressions: 9, pageViews: 4, productViews: 3 } },
      searchDownloadsByCountry: { US: 2 }, searchDownloadPagesByCountry: { US: day.searchDownloadPages } },
    { ...pending, searchDiscoveryByCountry: null, searchDownloadsByCountry: null, searchDownloadPagesByCountry: null },
  ];
  const original = structuredClone(stored);
  const store = makeStore({
    get: async () => null, put: async () => {},
    snapshot: async () => new Map([["data/1/analytics/2026-03.json", stored]]),
  }, { cacheReads: true });

  const raw = await loadRawBundle(store, ["1"], "2026-03-18");
  expect(raw.analytics["1"]).toStrictEqual([day, pending]);
  expect(stored).toStrictEqual(original);
});

test("the dashboard keeps a confirmed sales zero separate from an unverified placeholder", async () => {
  const sale = { total: 0, redownloads: 0, byCountry: {}, proceedsUsd: 0 };
  const store = makeStore({
    get: async () => null, put: async () => {},
    snapshot: async () => new Map<string, unknown>([
      ["data/1/sales/2026-03.json", [
        { ...sale, day: "2026-03-16" }, { ...sale, day: "2026-03-17", reportAvailable: true },
      ]],
    ]),
  }, { cacheReads: true });
  const raw = await loadRawBundle(store, ["1"], "2026-03-18", 1);
  expect(raw.sales["1"][1].reportAvailable).toBe(true);
  for (const metric of ["downloads", "proceedsUsd", "redownloads"] as const) {
    expect(buildSeries({
      id: "c", title: "Test", metric, appIds: ["1"], viz: "area",
      range: "7d", bucket: "day", breakdown: "none", compare: "none",
    }, raw)).toEqual({ kind: "area", points: [{ day: "2026-03-17", value: 0 }] });
  }
});

test("historical redownloads fill legacy gaps without changing first downloads or revenue", async () => {
  const sale = { day: "2026-03-03", total: 12, byCountry: { US: 12 }, redownloads: 0, proceedsUsd: 3 };
  const sales = [
    sale,
    { ...sale, day: "2026-03-04", redownloads: 2, redownloadsByCountry: { JP: 2 } },
    { ...sale, day: "2026-03-05", redownloadsByCountry: {} },
    { ...sale, day: "2026-03-06", redownloads: 1 },
  ];
  const store = makeStore({
    get: async () => null, put: async () => {},
    snapshot: async () => new Map<string, unknown>([
      ["data/config.json", { apps: { "1": { countFrom: "2026-03-02" } } }],
      ["data/1/sales/2026-03.json", sales],
      ["data/corrections/redownloads.json", {
        "1": {
          "2026-03-01": { US: 50 }, "2026-03-02": { GB: 4 }, "2026-03-03": { GB: 1, CA: 2 },
          "2026-03-04": { JP: 8 }, "2026-03-05": { ES: 3 }, "2026-03-06": { GB: 5 },
        },
        "2": { "2026-02-28": { DE: 90 } },
        "3": { "2026-03-02": { FR: 40 } },
      }],
    ]),
  }, { cacheReads: true });
  const raw = await loadRawBundle(store, ["1", "2"], "2026-03-08", 1);
  const card: ChartCard = {
    id: "re", title: "Redownloads", metric: "redownloads", appIds: "all", viz: "area",
    range: "all", bucket: "day", breakdown: "none", compare: "none",
  };
  expect(buildSeries(card, raw)).toEqual({ kind: "area", points: [
    { day: "2026-03-02", value: 4 }, { day: "2026-03-03", value: 3 },
    { day: "2026-03-04", value: 2 }, { day: "2026-03-05", value: 0 }, { day: "2026-03-06", value: 1 },
  ] });
  const countries = buildSeries({ ...card, breakdown: "country", viz: "stackedArea" }, raw);
  if (countries.kind !== "stackedArea") throw new Error("Expected country breakdown");
  expect(Object.fromEntries(countries.series.map(s => [s.key, s.points.map(p => p.value)])))
    .toEqual({ GB: [4, 1], CA: [2], JP: [2] });
  expect(raw.sales["1"]).toEqual(sales);
  expect(sale.redownloads).toBe(0);
  for (const [metric, value] of [["downloads", 12], ["proceedsUsd", 3]] as const) {
    expect(buildSeries({ ...card, metric }, raw)).toEqual({
      kind: "area", points: sales.map(({ day }) => ({ day, value })),
    });
  }
});

test("charts retain the preceding report month long after Berlin discovery", async () => {
  const files = new Map<string, unknown>([
    ["data/1/meta.json", { name: "New", firstSeen: "2026-07-01" }],
    ["data/1/analytics/2026-06.json", [{ day: "2026-06-30", downloads: 17 }]],
  ]);
  const store = { readJson: async (key: string, fallback: unknown) => files.get(key) ?? fallback };
  const raw = await loadRawBundle(store as any, ["1"], "2026-12-01");
  expect(raw.analytics["1"]).toEqual([{ day: "2026-06-30", downloads: 17 }]);
});

test.each([undefined, "2026-04-01"])("keeps recent backfilled history for firstSeen %s", async firstSeen => {
  const store = makeStore({
    get: async () => null, put: async () => {},
    snapshot: async () => new Map<string, unknown>([
      ["data/1/meta.json", firstSeen ? { name: "New", firstSeen } : null],
      ["data/1/analytics/2026-03.json", [{ day: "2026-03-30", downloads: 5 }]],
      ["data/corrections/redownloads.json", { "1": { "2026-03-30": { US: 2 } } }],
    ]),
  }, { cacheReads: true });
  const raw = await loadRawBundle(store, ["1"], "2026-04-01");
  expect(raw.analytics["1"].map(r => r.downloads)).toEqual([5]);
  expect(raw.recovered?.["1"]["2026-03-30"]).toEqual({ US: 2 });
});

test("a two-month dashboard on March 31 includes February and counts March once", async () => {
  const store = makeStore({
    get: async () => null, put: async () => {},
    snapshot: async () => new Map([
      ["data/1/analytics/2026-02.json", [{ day: "2026-02-28", downloads: 5 }]],
      ["data/1/analytics/2026-03.json", [{ day: "2026-03-31", downloads: 2 }]],
    ]),
  }, { cacheReads: true });
  const raw = await loadRawBundle(store, ["1"], "2026-03-31", 2);
  expect(raw.analytics["1"].map(r => r.downloads)).toEqual([2, 5]);
});

// Every chart, funnel and breakdown on Glance and the per-app page reads through loadRawBundle,
// so the countFrom cutoff (app transfer) is applied here once for all of them.
test("loadRawBundle drops every pre-countFrom row of a transferred app and keeps other apps whole", async () => {
  const a = (day: string, downloads: number) => ({
    day, impressions: 10, pageViews: 5, downloads, sessions: 0,
    activeDevices: 0, deletions: 0, crashes: 0, bySource: { search: downloads },
  });
  const s = (day: string, proceedsEur: number) => ({ day, byCountry: { US: 1 }, total: 1, redownloads: 0, proceedsUsd: proceedsEur, proceedsEur });
  const files: Record<string, unknown> = {
    "data/config.json": { apps: { "1": { hidden: false, archived: false, keywords: [], countFrom: "2026-11-01" } } },
    "data/1/meta.json": { name: "Transferred" },
    "data/2/meta.json": { name: "Own" },
    "data/1/analytics/2026-10.json": [a("2026-10-31", 50)],
    "data/1/analytics/2026-11.json": [a("2026-11-01", 2)],
    "data/1/sales/2026-10.json": [s("2026-10-31", 9.99)],
    "data/1/sales/2026-11.json": [s("2026-11-01", 4.99)],
    "data/1/ratings/2026-10.json": [{ day: "2026-10-31", byCountry: {}, avg: 4.8, count: 900 }],
    "data/1/keywords/2026-10.json": [{ day: "2026-10-31", term: "x", country: "us", rank: 1 }],
    "data/1/reviews.json": [
      { id: "old", rating: 5, title: "", body: "", reviewer: "", territory: "USA", createdDate: "2026-10-20T10:00:00-07:00", responded: false },
      { id: "new", rating: 4, title: "", body: "", reviewer: "", territory: "USA", createdDate: "2026-11-01T10:00:00-07:00", responded: false },
    ],
    "data/2/analytics/2026-10.json": [a("2026-10-31", 7)],
    "data/2/sales/2026-10.json": [s("2026-10-31", 1.5)],
    "data/2/reviews.json": [{ id: "own", rating: 5, title: "", body: "", reviewer: "", territory: "USA", createdDate: "2026-10-20T10:00:00-07:00", responded: false }],
  };
  const store = { readJson: async (p: string, fb: unknown) => (p in files ? files[p] : fb) };
  const raw = await loadRawBundle(store as any, ["1", "2"], "2026-11-02", 4);
  expect(raw.analytics["1"].map((r) => r.day)).toEqual(["2026-11-01"]);
  expect(raw.sales["1"].map((r) => r.day)).toEqual(["2026-11-01"]);
  expect(raw.ratings["1"]).toEqual([]);
  expect(raw.keywords["1"]).toEqual([]);
  expect(raw.reviews["1"].map((r) => r.id)).toEqual(["new"]);
  expect(raw.analytics["2"].map((r) => r.day)).toEqual(["2026-10-31"]);
  expect(raw.sales["2"].map((r) => r.day)).toEqual(["2026-10-31"]);
  expect(raw.reviews["2"].map((r) => r.id)).toEqual(["own"]);
});
