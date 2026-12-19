import { test, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ensureOngoingRequest, parseAnalyticsCsv, parseAnalyticsCsvs, parseAnalyticsGroups, reconciledTraffic } from "@/lib/sources/analytics";

const engagementCsv = readFileSync(__dirname + "/../../fixtures/analytics-app-store-engagement.csv", "utf8");
const downloadsCsv = readFileSync(__dirname + "/../../fixtures/analytics-app-downloads.csv", "utf8");

test("parseAnalyticsCsv handles long-format engagement CSV (impressions + page views)", () => {
  const days = parseAnalyticsCsv(engagementCsv);
  expect(days["2026-05-18"]).toMatchObject({
    day: "2026-05-18",
    impressions: 1600,
    pageViews: 390,
    downloads: 0,
    trafficBySource: {
      "App Store search": { impressions: 1200, pageViews: 300 },
      "App Store browse": { impressions: 400, pageViews: 90 },
    },
  });
  expect(days["2026-05-19"]).toMatchObject({
    day: "2026-05-19", impressions: 800, pageViews: 200, downloads: 0,
  });
});

test("parseAnalyticsCsv handles long-format downloads CSV (First-time only, splits bySource)", () => {
  const days = parseAnalyticsCsv(downloadsCsv);
  expect(days["2026-05-18"]).toMatchObject({
    day: "2026-05-18",
    downloads: 100,
    impressions: 0,
    pageViews: 0,
    bySource: { "App Store search": 80, "App Store browse": 20 },
  });
  expect(days["2026-05-19"].downloads).toBe(60);
});

test("parseAnalyticsCsvs merges multiple chunks into one AnalyticsDay per date", () => {
  const days = parseAnalyticsCsvs([engagementCsv, downloadsCsv]);
  expect(days["2026-05-18"]).toMatchObject({
    day: "2026-05-18",
    impressions: 1600,
    pageViews: 390,
    downloads: 100,
    bySource: { "App Store search": 80, "App Store browse": 20 },
  });
});

test("parseAnalyticsCsvs ignores empty chunks and unrecognized schemas", () => {
  const days = parseAnalyticsCsvs(["", "\n\n", "Date,Foo\n2026-05-18,1"]);
  expect(Object.keys(days)).toEqual([]);
});

test("ensureOngoingRequest creates when none exist", async () => {
  const create = vi.fn(async () => ({ id: "req1" }));
  const list = vi.fn(async () => []);
  const id = await ensureOngoingRequest("app1", list, create);
  expect(create).toHaveBeenCalledWith("app1");
  expect(id).toBe("req1");
});

test("ensureOngoingRequest reuses existing", async () => {
  const create = vi.fn();
  const list = vi.fn(async () => [{ id: "existing" }]);
  expect(await ensureOngoingRequest("app1", list, create as any)).toBe("existing");
  expect(create).not.toHaveBeenCalled();
});

// Apple's ONGOING DAILY analytics instances each restate a rolling window, so the SAME
// calendar date appears in several instances. Summing them double-counts (the real NetGuard
// bug: 2026-06-01 showed 26 = 13+13). Per report, each date must come from its newest instance.
const DL = "App Downloads Standard";
const ENG = "App Store Discovery and Engagement Standard";

test("Discovery keeps all segments of the newest day and separates referral views from search", () => {
  const header = "Date,Counts,Event,Source Type,Source Info\n";
  const groups = [
    { report: ENG, processingDate: "2026-06-02", segments: [
      header + "2026-06-01,800,Impression,App Store browse,\n",
    ] },
    { report: ENG, processingDate: "2026-06-03", segments: [
      header + "2026-06-01,40,Impression,App Store search,\n2026-06-01,3,Page view,App referrer,unneeded\n",
      header + "2026-06-01,20,Impression,App Store search,\n2026-06-01,4,Page view,App Store search,\n",
    ] },
    { report: DL, processingDate: "2026-06-02", segments: [
      "Date,Counts,Download Type,Source Type\n2026-06-01,2,First-time download,Web referrer\n",
    ] },
  ];
  const expected = {
    impressions: 60, pageViews: 7, downloads: 2, bySource: { "Web referrer": 2 },
    trafficBySource: {
      "App Store search": { impressions: 60, pageViews: 4 },
      "App referrer": { impressions: 0, pageViews: 3 },
    },
  };
  for (const reports of [groups, [...groups].reverse()]) {
    const row = parseAnalyticsGroups(reports)["2026-06-01"];
    expect(row).toMatchObject(expected);
    expect(row.trafficBySource).toEqual(expected.trafficBySource);
    expect(JSON.stringify(row)).not.toContain("unneeded");
  }
});

test.each(["", "  ", "__proto__", "constructor", "toString", "unrecognized vendor"])(
  "missing or unrecognized source %j keeps totals and suppresses an incomplete traffic split",
  (source) => {
    const csv = "Date,Counts,Event,Source Type\n" +
      "2026-06-01,30,Impression,App Store search\n" +
      "2026-06-01,2,Page view," + source + "\n" +
      "2026-06-01,3,Page view,Web referrer\n";
    const day = parseAnalyticsCsvs([csv,
      "Date,Counts,Download Type,Source Type\n2026-06-01,4,First-time download," + source + "\n",
    ])["2026-06-01"];
    expect(day).toMatchObject({ impressions: 30, pageViews: 5, downloads: 4 });
    expect(day.trafficBySource).toBeUndefined();
    expect(Object.keys(day.bySource)).toEqual([]);
    expect(({} as { pageViews?: number }).pageViews).toBeUndefined();
  },
);

test("page views include product and developer pages for each source", () => {
  const csv = [
    "Date,Counts,Event,Source Type,Page Type",
    "2026-06-01,2,Page view,App Store browse,Product page",
    "2026-06-01,1,Page view,App Store browse,Developer page",
    "2026-06-01,8,Impression,App Store browse,Product page",
  ].join("\n");
  expect(parseAnalyticsCsvs([csv])["2026-06-01"]).toMatchObject({
    impressions: 8, pageViews: 3,
    trafficBySource: { "App Store browse": { impressions: 8, pageViews: 3 } },
  });
});

test("a missing Source Type column cannot imply zero views from referrals", () => {
  const day = parseAnalyticsCsvs([
    "Date,Counts,Event\n2026-06-01,7,Page view\n",
    "Date,Counts,Event,Source Type\n2026-06-01,4,Impression,App Store browse\n",
  ])["2026-06-01"];
  expect(day).toMatchObject({ pageViews: 7, impressions: 4 });
  expect(day.trafficBySource).toBeUndefined();
});

test("cached traffic needs safe categories and exact integer counts for both metrics", () => {
  const search = { impressions: 12, pageViews: 4 };
  const row = { ...search, trafficBySource: { "App Store search": search } };
  expect(reconciledTraffic(row)).toEqual(row.trafficBySource);
  expect(reconciledTraffic({ ...row, impressions: 15 })).toBeUndefined();
  expect(reconciledTraffic({ ...row, pageViews: 3 })).toBeUndefined();
  expect(reconciledTraffic({ ...row, trafficBySource: { ["__proto__"]: search } })).toBeUndefined();
  for (const n of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    const bad = { impressions: n, pageViews: 4 };
    expect(reconciledTraffic({ ...bad, trafficBySource: { "App referrer": bad } })).toBeUndefined();
  }
});

test("parseAnalyticsGroups dedupes overlapping daily instances (newest wins per date)", () => {
  const days = parseAnalyticsGroups([
    { report: DL, processingDate: "2026-06-03", segments: [
      "Date,Counts,Download Type,Source Type\n2026-06-02,35,First-time download,App Store search\n2026-06-01,13,First-time download,App Store search\n",
    ] },
    { report: DL, processingDate: "2026-06-02", segments: [
      "Date,Counts,Download Type,Source Type\n2026-06-01,13,First-time download,App Store search\n",
    ] },
  ]);
  expect(days["2026-06-01"].downloads).toBe(13); // not 26
  expect(days["2026-06-02"].downloads).toBe(35);
});

test("parseAnalyticsGroups sums multiple segments within a single instance", () => {
  const days = parseAnalyticsGroups([
    { report: DL, processingDate: "2026-06-03", segments: [
      "Date,Counts,Download Type,Source Type\n2026-06-01,8,First-time download,App referrer\n",
      "Date,Counts,Download Type,Source Type\n2026-06-01,5,First-time download,App Store search\n",
    ] },
  ]);
  expect(days["2026-06-01"].downloads).toBe(13);
  expect(days["2026-06-01"].bySource).toEqual({ "App referrer": 8, "App Store search": 5 });
});

test("a Discovery row alone cannot confirm a new zero-download day", () => {
  const engagement = { report: ENG, processingDate: "2026-06-03", segments: ["Date,Counts,Event\n2026-06-02,40,Impression\n"] };
  expect(parseAnalyticsGroups([engagement])["2026-06-02"].downloadsPending).toBe(true);
  const downloads = { report: DL, processingDate: "2026-06-03", segments: ["Date,Counts,Download Type\n2026-06-02,1,Redownload\n"] };
  expect(parseAnalyticsGroups([engagement, downloads])["2026-06-02"].downloadsPending).toBeFalsy();
});

test("parseAnalyticsGroups merges downloads + engagement reports for the same date", () => {
  const days = parseAnalyticsGroups([
    { report: DL, processingDate: "2026-06-03", segments: [
      "Date,Counts,Download Type\n2026-06-01,13,First-time download\n",
    ] },
    { report: ENG, processingDate: "2026-06-03", segments: [
      "Date,Counts,Event\n2026-06-01,100,Impression\n2026-06-01,40,Page view\n",
    ] },
  ]);
  expect(days["2026-06-01"]).toMatchObject({ downloads: 13, impressions: 100, pageViews: 40 });
});
