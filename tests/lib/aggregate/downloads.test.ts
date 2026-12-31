import { test, expect } from "vitest";
import { downloadsSeries, totals, analyticsTotals, analyticsDownloadsSeries, portfolioDownloads, downloadCoverage } from "@/lib/aggregate/downloads";
import { addDays } from "@/lib/dates";
import type { AnalyticsDay, SalesDay } from "@/lib/store/paths";

const sales: SalesDay[] = [
  { day: "2026-05-17", byCountry: { DE: 5 }, total: 5, redownloads: 0, proceedsUsd: 0 },
  { day: "2026-05-18", byCountry: { DE: 7, US: 1 }, total: 8, redownloads: 0, proceedsUsd: 0 },
];

const analytics: AnalyticsDay[] = [
  { day: "2026-05-17", impressions: 0, pageViews: 0, downloads: 5, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {} },
  { day: "2026-05-18", impressions: 0, pageViews: 0, downloads: 8, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {} },
];

test("downloadsSeries returns {day,value}", () => {
  expect(downloadsSeries(sales)).toEqual([
    { day: "2026-05-17", value: 5 }, { day: "2026-05-18", value: 8 },
  ]);
});

test("totals computes total + today + delta", () => {
  expect(totals(sales, "2026-05-18")).toEqual({ total: 13, today: 8, prev: 5, deltaPct: 60 });
});

test("totals returns today=null when the requested day has no row (distinguish 'no data' from a real 0)", () => {
  expect(totals(sales, "2026-05-19").today).toBeNull();
});

test("analyticsTotals returns today=null when the requested day has no row", () => {
  expect(analyticsTotals(analytics, "2026-05-18").today).toBe(8);
  expect(analyticsTotals(analytics, "2026-05-19").today).toBeNull();
});

test("portfolio uses one shared analytics date and an exact 28-day window", () => {
  const a = Array.from({ length: 30 }, (_, i) => ({ day: addDays("2026-11-15", i), downloads: 3 }));
  const b = [{ day: "2026-12-13", downloads: 0, downloadsProcessed: "2026-12-14" }, { day: "2026-12-12", downloads: 8 }];
  expect(portfolioDownloads({ a, b, unlisted: [] })).toEqual({
    day: "2026-12-13", downloads: 3, apps: 2, total28: 92,
  });
  expect(portfolioDownloads({ a, b: [b[0], { ...b[1], day: "2026-12-11" }] })?.total28).toBeNull();
  expect(portfolioDownloads({ a: [], b: [] })).toBeNull();
  expect(portfolioDownloads({ a: [a[0]], b })).toBeNull();
  const delayed = [{ ...b[0], downloadsPending: true as const }, b[1]];
  expect(portfolioDownloads({ a, b: delayed })?.day).toBe("2026-12-12");
  expect(portfolioDownloads({ a, b: delayed.slice(0, 1) })).toEqual(portfolioDownloads({ a }));
});

test("disjoint report dates still give a dated subtotal without adding older, pending or inactive values", () => {
  const [older, latest] = analytics;
  const coverage = downloadCoverage({
    early: [older, { ...latest, downloadsPending: true }],
    late: [latest, { ...latest, downloads: 0, downloadsProcessed: "2026-05-19" }],
    new: [{ ...latest, downloadsPending: true }],
    retired: [{ ...latest, day: "2026-05-19" }],
  }, ["early", "late", "new", "empty"]);
  expect(coverage).toEqual({
    shared: null,
    latest: { day: latest.day, downloads: 0, apps: 1 },
    pending: ["early"],
    unreported: ["new", "empty"],
  });
});

test("separates the newest available day from the complete portfolio and excludes discovery-only days", () => {
  const [older, latest] = analytics;
  const future = { ...latest, day: "2026-05-19", downloadsPending: true as const };
  expect(downloadCoverage({ a: [latest, older, future], b: [older, future] }, ["a", "b"])).toEqual({
    shared: { day: older.day, downloads: 10, apps: 2, total28: null },
    latest: { day: latest.day, downloads: 8, apps: 1 },
    pending: ["b"],
    unreported: [],
  });
  expect(downloadCoverage({ a: [future] }, ["a"])).toEqual({
    shared: null, latest: null, pending: [], unreported: ["a"],
  });
});

test("matching dates use the same cohort and amounts for both summaries", () => {
  const { latest, shared, pending } = downloadCoverage({ a: analytics, b: analytics }, ["a", "b"]);
  expect(shared).toMatchObject({ day: "2026-05-18", downloads: 16, apps: 2 });
  expect(shared).toMatchObject(latest!);
  expect(pending).toEqual([]);
});

test("Discovery placeholders do not supply a shared day, a baseline or a first download", () => {
  const [older, latest] = analytics;
  const placeholder: AnalyticsDay = { ...latest, downloads: 0, impressions: 12, discoveryReported: true };
  for (const row of [placeholder, { ...placeholder, downloadsProcessed: older.day },
    { ...latest, downloadsProcessed: "2026-02-31" }, { ...latest, downloadsProcessed: "9999-12-31" },
    { ...latest, day: "9999-12-31" }, { ...latest, day: "2026-04-31" }]) {
    const rows = [older, row];
    expect(downloadCoverage({ a: analytics, b: rows }, ["a", "b"])).toEqual({
      shared: { day: older.day, apps: 2, downloads: 10, total28: null },
      latest: { day: latest.day, apps: 1, downloads: 8 }, pending: ["b"], unreported: [],
    });
    expect(analyticsDownloadsSeries(rows)).toEqual([{ day: older.day, value: 5 }]);
    expect(analyticsTotals(rows, latest.day)).toMatchObject({ today: null, total: 5 });
  }
  expect(analyticsTotals([{ ...placeholder, downloadsProcessed: "2026-05-19" }], latest.day).today).toBe(0);
});
