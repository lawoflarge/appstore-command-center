import { expect, test } from "vitest";
import { addDays } from "@/lib/dates";
import { runIntelligence, type Insights } from "@/lib/intelligence/engine";
import { compareSearchMarkets } from "@/lib/intelligence/search-markets";
import { runDailyCollection } from "@/lib/orchestrator";
import type { AnalyticsDay } from "@/lib/store/paths";
import { makeStore } from "@/lib/store/store";

const snapshot = "2027-01-08";
const search = "App Store search";

function days(): AnalyticsDay[] {
  return Array.from({ length: 14 }, (_, i) => {
    const day = addDays(snapshot, i - 16);
    const country = i < 7 ? "US" : "DE";
    return {
      day, impressions: 9, pageViews: 4, downloads: 3, sessions: 0, activeDevices: 0, crashes: 0, deletions: 0,
      discoveryProcessed: day, discoveryReported: true, downloadsProcessed: day,
      trafficBySource: {
        [search]: { impressions: 4, pageViews: 3 },
        "App Store browse": { impressions: 5, pageViews: 1 },
      },
      searchDiscoveryByCountry: { [country]: { impressions: 4, pageViews: 3, productViews: 2 } },
      bySource: { [search]: 2, "Web referrer": 1 },
      searchDownloadsByCountry: { JP: 1, [country]: 1 },
    };
  });
}

const expected = {
  through: "2027-01-05", downloadsComplete: true,
  rows: [
    { country: "DE", impressions: [0, 28], views: [0, 14], downloads: [0, 7] },
    { country: "JP", impressions: [0, 0], views: [0, 0], downloads: [7, 7] },
    { country: "US", impressions: [28, 0], views: [14, 0], downloads: [7, 0] },
  ],
};

test("exact calendar weeks use only Search product views and retain download-only countries", () => {
  const rows = days();
  const extra = [{ ...rows[0], day: "2026-12-22" }, { ...rows[1], day: "2027-01-06" }];
  expect(compareSearchMarkets([...extra, ...rows.reverse()], snapshot)).toEqual(expected);
  expect(compareSearchMarkets([...rows, rows[1]], snapshot)).toBeUndefined();
  expect(compareSearchMarkets([...rows.slice(1), rows[1]], snapshot)).toBeUndefined();
  expect(compareSearchMarkets([...rows.slice(1), ...extra], snapshot)).toBeUndefined();
  expect(compareSearchMarkets(rows, "invalid")).toBeUndefined();
});

test("both Discovery weeks need dated, reconciled country splits", () => {
  for (const discoveryProcessed of [undefined, "2026-12-22", "2027-01-09", "2026-12-32"]) {
    const rows = days();
    rows[0].discoveryProcessed = discoveryProcessed;
    expect(compareSearchMarkets(rows, snapshot)).toBeUndefined();
  }
  const rows = days();
  rows[13].searchDiscoveryByCountry = null;
  expect(compareSearchMarkets(rows, snapshot)).toBeUndefined();
  rows[13].searchDiscoveryByCountry = { DE: { impressions: 4, pageViews: 3, productViews: 4 } };
  expect(compareSearchMarkets(rows, snapshot)).toBeUndefined();
});

test("a missing or invalid Downloads day hides all country downloads but keeps Discovery", () => {
  const partial = { through: expected.through, downloadsComplete: false, rows: [
    { country: "DE", impressions: [0, 28], views: [0, 14] },
    { country: "US", impressions: [28, 0], views: [14, 0] },
  ] };
  const invalid: Partial<AnalyticsDay>[] = [
    { downloadsPending: true }, { downloadsProcessed: undefined }, { downloadsProcessed: "2027-01-09" },
    { downloadsProcessed: "2026-12-22" }, { downloadsProcessed: "invalid" },
    { searchDownloadsByCountry: null }, { searchDownloadsByCountry: { US: 1 } },
  ];
  for (const patch of invalid) {
    const rows = days();
    Object.assign(rows[0], patch);
    expect(compareSearchMarkets(rows, snapshot)).toStrictEqual(partial);
  }
});

test("dated zero traffic requires confirmed Discovery coverage", () => {
  const rows: AnalyticsDay[] = days().map(row => ({
    ...row, impressions: 0, pageViews: 0, trafficBySource: {}, searchDiscoveryByCountry: {},
  }));
  expect(compareSearchMarkets(rows, snapshot)?.rows).toEqual(expected.rows.map(({ country, downloads }) => ({
    country, downloads, impressions: [0, 0], views: [0, 0],
  })));
  delete rows[0].discoveryReported;
  expect(compareSearchMarkets(rows, snapshot)).toBeUndefined();
});

test("confirmed zeros and non-product page activity leave the result empty", () => {
  const rows = days().map(row => ({
    ...row, impressions: 0, pageViews: 1, downloads: 0, bySource: {},
    trafficBySource: { [search]: { impressions: 0, pageViews: 1 } },
    searchDiscoveryByCountry: { US: { impressions: 0, pageViews: 1, productViews: 0 } },
    searchDownloadsByCountry: {},
  }));
  expect(compareSearchMarkets(rows, snapshot)).toEqual({ through: expected.through, downloadsComplete: true, rows: [] });
});

test("overflow in weekly Search totals suppresses only the affected comparison", () => {
  const rows = days();
  const big = Number.MAX_SAFE_INTEGER;
  Object.assign(rows[0], { downloads: big, bySource: { [search]: big }, searchDownloadsByCountry: { DE: big } });
  const partial = compareSearchMarkets(rows, snapshot);
  expect(partial?.downloadsComplete).toBe(false);
  expect(partial?.rows.every(row => !row.downloads)).toBe(true);
  Object.assign(rows[0], { impressions: big, pageViews: 0, trafficBySource: { [search]: { impressions: big, pageViews: 0 } },
    searchDiscoveryByCountry: { DE: { impressions: big, pageViews: 0, productViews: 0 } } });
  expect(compareSearchMarkets(rows, snapshot)).toBeUndefined();
});

test("the refresh finish step builds country comparisons from the two existing month reads after ownership filtering", async () => {
  const files = new Map<string, unknown>([
    ["data/1/analytics/2026-12.json", days()],
    ["data/1/analytics/2027-01.json", days()],
  ]);
  const reads: string[] = [];
  const store = makeStore({
    get: async <T>(key: string) => {
      if (key.includes("/analytics/")) reads.push(key);
      return files.has(key) ? { value: files.get(key) as T, sha: "1" } : null;
    },
    put: async (key, value) => { files.set(key, value); },
  });
  const unused = async () => { throw new Error("No collection expected"); };
  const finish = async () => {
    await runDailyCollection({ store, day: snapshot, appIds: [], deps: {
      discoverApps: async () => [{ appId: "1", name: "Example", bundleId: "b", sku: "s",
        firstSeen: "2026-01-01", hidden: false, archived: false, releases: [] }],
      collectSales: unused, collectAnalytics: unused, collectKeywords: unused,
      collectReviews: unused, collectRatings: unused, runIntelligence,
    } });
    return (files.get("data/insights.json") as Insights).apps["1"].searchMarkets;
  };
  expect(await finish()).toEqual(expected);
  expect(reads).toEqual(["data/1/analytics/2026-12.json", "data/1/analytics/2027-01.json"]);
  files.set("data/config.json", { apps: { "1": { countFrom: days()[1].day } } });
  expect(await finish()).toBeUndefined();
});

test("country page pairs require fourteen reconciled days and cannot be inferred from separate totals", () => {
  const rows = days();
  const list = { list: 1, product: 0, other: 0 };
  const page = { list: 0, product: 1, other: 0 };
  const other = { list: 0, product: 0, other: 1 };
  rows.forEach((row, i) => {
    row.searchDownloadPages = i < 7 ? { ...list, product: 1 } : { ...page, other: 1 };
    row.searchDownloadPagesByCountry = i < 7 ? { US: list, JP: page } : { DE: page, JP: other };
  });
  const result = () => compareSearchMarkets(rows, snapshot);
  expect(result()?.rows.map(r => [r.country, r.pages])).toEqual([
    ["DE", { list: [0, 0], product: [0, 7], other: [0, 0] }],
    ["JP", { list: [0, 0], product: [7, 0], other: [0, 7] }],
    ["US", { list: [7, 0], product: [0, 0], other: [0, 0] }],
  ]);
  for (const row of rows) {
    const before = row.searchDownloadPagesByCountry;
    for (const missing of [undefined, null, { JP: page }]) {
      row.searchDownloadPagesByCountry = missing;
      expect(result()).toStrictEqual(expected);
    }
    row.searchDownloadPagesByCountry = before;
  }
  Object.assign(rows[0], {
    downloads: 0, bySource: {}, searchDownloadsByCountry: undefined, searchDownloadPagesByCountry: undefined,
    searchDownloadPages: { list: 0, product: 0, other: 0 },
  });
  expect(result()?.rows[2].pages?.list).toEqual([6, 0]);
  rows[0].downloadsPending = true;
  expect(result()?.rows.every(r => !r.pages && !r.downloads)).toBe(true);
});
