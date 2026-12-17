// tests/lib/aggregate/series.test.ts
import { describe, it, expect } from "vitest";
import { buildSeries, type RawBundle } from "@/lib/aggregate/series";
import type { ChartCard } from "@/lib/dashboards/types";

const fakeBundle = (): RawBundle => ({
  apps: { "1": { name: "Alpha" }, "2": { name: "Beta" } },
  sales: {
    "1": [
      { day: "2026-05-20", byCountry: { US: 10 }, total: 10, redownloads: 1, proceedsUsd: 5 },
      { day: "2026-05-21", byCountry: { US: 12 }, total: 12, redownloads: 0, proceedsUsd: 6 },
      { day: "2026-05-22", byCountry: { US: 14 }, total: 14, redownloads: 2, proceedsUsd: 7 },
    ],
    "2": [
      { day: "2026-05-22", byCountry: { US: 4 }, total: 4, redownloads: 0, proceedsUsd: 2 },
    ],
  },
  analytics: { "1": [], "2": [] },
  ratings: { "1": [], "2": [] },
  reviews: { "1": [], "2": [] },
  keywords: { "1": [], "2": [] },
  today: "2026-05-22",
});

const baseCard: ChartCard = {
  id: "c1", title: "Downloads", metric: "downloads", viz: "area",
  appIds: ["1"], range: "7d", bucket: "day", breakdown: "none", compare: "none",
};

it("groups review counts and response rates into the same Berlin day", () => {
  const raw = fakeBundle();
  raw.reviews["1"] = [
    { id: "a", createdDate: "2026-05-21T22:01:00Z", responded: true },
    { id: "b", createdDate: "2026-05-22", responded: false },
  ];
  const series = (metric: "reviewCount" | "responseRate") => buildSeries({ ...baseCard, metric }, raw);
  expect(series("reviewCount")).toEqual({ kind: "area", points: [{ day: raw.today, value: 2 }] });
  expect(series("responseRate")).toEqual({ kind: "area", points: [{ day: raw.today, value: 0.5 }] });
});

it("weights portfolio star ratings and reply rates by their sample sizes", () => {
  const raw = fakeBundle();
  const day = raw.today;
  raw.ratings["1"] = [{ day, avg: 5, count: 1 }];
  raw.ratings["2"] = [{ day, avg: 3, count: 3 }];
  const review = (responded: boolean, id: string) => ({
    id, rating: 4, title: "", body: "", reviewer: "", territory: "US", createdDate: day, responded,
  });
  raw.reviews["1"] = [review(true, "a")];
  raw.reviews["2"] = [review(false, "b"), review(true, "c"), review(false, "d")];
  const series = (metric: "avgRating" | "responseRate") => buildSeries({ ...baseCard, metric, appIds: "all" }, raw);
  expect(series("avgRating")).toEqual({ kind: "area", points: [{ day, value: 3.5 }] });
  expect(series("responseRate")).toEqual({ kind: "area", points: [{ day, value: 0.5 }] });
  raw.ratings["1"][0].count = 0;
  raw.ratings["2"][0].count = 0;
  expect(series("avgRating")).toEqual({ kind: "area", points: [] });
});

it("rank history stays separate by storefront, term, and app", () => {
  const raw = fakeBundle();
  const record = { day: "2026-05-21", term: "game", country: "us", rank: 3 };
  raw.keywords["1"] = [record, { ...record, country: "ca", rank: 7 }, { ...record, term: "quiz", rank: 8 }];
  raw.keywords["2"] = [{ ...record, rank: 20 }];
  const r = buildSeries({ ...baseCard, appIds: "all", metric: "keywordRank", keywordTerm: "game" }, raw);
  if (r.kind !== "multiLine") throw new Error("Different rankings need separate lines");
  expect(r.series.map(s => s.points[0].value).sort((a, b) => a - b)).toEqual([3, 7, 20]);
  expect(new Set(r.series.map(s => s.label)).size).toBe(3);
});

it("one visible rank compares only the same app, term and storefront", () => {
  const raw = fakeBundle();
  const record = { day: "2026-05-21", term: "quiz", country: "us", rank: 3 };
  raw.keywords["1"] = [record, { ...record, country: "ca", rank: null },
    { ...record, day: "2026-05-14", rank: 7 }, { ...record, day: "2026-05-14", country: "ca", rank: 11 }];
  raw.keywords["2"] = [{ ...record, day: "2026-05-14", rank: 8 }];
  const r = buildSeries({ ...baseCard, appIds: "all", metric: "keywordRank", compare: "prevPeriod" }, raw);
  expect(r).toEqual({ kind: "area", points: [{ day: record.day, value: 3 }], compare: [{ day: record.day, value: 7 }] });
});

it("a country split of redownloads never substitutes first-time downloads", () => {
  const raw = fakeBundle();
  Object.assign(raw.sales["1"][0], { redownloadsByCountry: { CA: 1 } });
  const r = buildSeries({ ...baseCard, metric: "redownloads", viz: "stackedArea", breakdown: "country" }, raw);
  if (r.kind !== "stackedArea") throw new Error();
  expect(r.series).toEqual([{ key: "CA", label: "CA", points: [{ day: "2026-05-20", value: 1 }] }]);
});

describe("buildSeries — area", () => {
  it("returns daily points within the range", () => {
    const r = buildSeries(baseCard, fakeBundle());
    expect(r.kind).toBe("area");
    if (r.kind !== "area") return;
    expect(r.points).toEqual([
      { day: "2026-05-20", value: 10 },
      { day: "2026-05-21", value: 12 },
      { day: "2026-05-22", value: 14 },
    ]);
  });

  it("sums across multiple apps when appIds=all", () => {
    const r = buildSeries({ ...baseCard, appIds: "all" }, fakeBundle());
    if (r.kind !== "area") throw new Error();
    const may22 = r.points.find((p) => p.day === "2026-05-22");
    expect(may22?.value).toBe(18); // 14 + 4
  });
});

describe("buildSeries — bar", () => {
  it("returns the same point shape as area", () => {
    const r = buildSeries({ ...baseCard, viz: "bar" }, fakeBundle());
    expect(r.kind).toBe("bar");
  });
});

describe("buildSeries — heatmap", () => {
  it("returns one point per day", () => {
    const r = buildSeries({ ...baseCard, viz: "heatmap", range: "30d" }, fakeBundle());
    expect(r.kind).toBe("heatmap");
  });
});

describe("buildSeries — range windowing", () => {
  it("7d range keeps last 7 days inclusive of today", () => {
    const bundle = fakeBundle();
    const r = buildSeries({ ...baseCard, range: "7d" }, bundle);
    if (r.kind !== "area") throw new Error();
    for (const p of r.points) {
      expect(p.day >= "2026-05-16").toBe(true);
      expect(p.day <= "2026-05-22").toBe(true);
    }
  });
});

describe("buildSeries — multiLine breakdown=app", () => {
  it("returns one series per app", () => {
    const card: ChartCard = { ...baseCard, viz: "multiLine", appIds: "all", breakdown: "app" };
    const r = buildSeries(card, fakeBundle());
    if (r.kind !== "multiLine") throw new Error();
    expect(r.series).toHaveLength(2);
    const alpha = r.series.find((s) => s.key === "1");
    expect(alpha?.label).toBe("Alpha");
    expect(alpha?.points.at(-1)?.value).toBe(14);
  });
});

describe("buildSeries — stackedArea breakdown=country", () => {
  it("returns one series per country across the window", () => {
    const card: ChartCard = { ...baseCard, viz: "stackedArea", appIds: "all", breakdown: "country" };
    const r = buildSeries(card, fakeBundle());
    if (r.kind !== "stackedArea") throw new Error();
    expect(r.series.some((s) => s.key === "US")).toBe(true);
  });
});

describe("buildSeries — smallMultiples", () => {
  it("returns one mini series per app regardless of breakdown", () => {
    const card: ChartCard = { ...baseCard, viz: "smallMultiples", appIds: "all", breakdown: "none" };
    const r = buildSeries(card, fakeBundle());
    if (r.kind !== "smallMultiples") throw new Error();
    expect(r.series).toHaveLength(2);
  });
});

describe("buildSeries — funnel", () => {
  it("returns Impressions → Page views → Downloads with rates between them", () => {
    const bundle = fakeBundle();
    bundle.analytics["1"] = [
      { day: "2026-05-22", impressions: 1000, pageViews: 200, sessions: 60, downloads: 30,
        activeDevices: 50, deletions: 0, crashes: 0, bySource: {} },
    ];
    const card: ChartCard = { ...baseCard, viz: "funnel", appIds: "all", range: "7d" };
    bundle.analytics["2"] = [{ ...bundle.analytics["1"][0], downloads: 0, downloadsPending: true }];
    const r = buildSeries(card, bundle);
    if (r.kind !== "funnel") throw new Error();
    expect(r.stages.map((s) => s.label)).toEqual(["Impressions", "Page views", "Downloads"]);
    expect(r.stages[0].value).toBe(1000);
    expect(r.stages[2].value).toBe(30);
    expect(r.stages[1].rate).toBeCloseTo(200 / 1000, 3);
    expect(r.stages[2].rate).toBeCloseTo(30 / 200, 3);
  });

  it("uses analytics downloads for the metric=downloads area chart when analytics has rows", () => {
    const bundle = fakeBundle();
    bundle.analytics["1"] = [
      { day: "2026-05-21", impressions: 0, pageViews: 0, sessions: 0, downloads: 7,
        activeDevices: 0, deletions: 0, crashes: 0, bySource: {} },
      { day: "2026-05-22", impressions: 0, pageViews: 0, sessions: 0, downloads: 9,
        activeDevices: 0, deletions: 0, crashes: 0, bySource: {} },
    ];
    const r = buildSeries({ ...baseCard, appIds: ["1"], range: "7d" }, bundle);
    if (r.kind !== "area") throw new Error();
    // analytics present → ignores the sales rows (10/12/14), uses analytics downloads (7/9)
    expect(r.points).toEqual([
      { day: "2026-05-21", value: 7 },
      { day: "2026-05-22", value: 9 },
    ]);
  });
});

describe("buildSeries — derived metric (convPageToInstall)", () => {
  it("computes downloads / pageViews per day", () => {
    const bundle = fakeBundle();
    bundle.analytics["1"] = [
      { day: "2026-05-22", impressions: 1000, pageViews: 200, sessions: 60, downloads: 30,
        activeDevices: 0, deletions: 0, crashes: 0, bySource: {} },
    ];
    const card: ChartCard = { ...baseCard, metric: "convPageToInstall", viz: "area", appIds: ["1"], range: "7d" };
    const row = bundle.analytics["1"][0];
    bundle.analytics["1"].push({ ...row, day: "2026-05-21", downloads: 0, downloadsPending: true });
    const r = buildSeries(card, bundle);
    if (r.kind !== "area") throw new Error();
    expect(r.points[0].value).toBeCloseTo(30 / 200, 3);
    expect(r.points).toHaveLength(1);
    bundle.analytics["2"] = [{ ...row, downloads: 5, pageViews: 50 }];
    const all = buildSeries({ ...card, appIds: "all" }, bundle);
    if (all.kind !== "area") throw new Error();
    expect(all.points[0].value).toBeCloseTo(35 / 250, 3);
  });
});

describe("buildSeries — compare=prevPeriod", () => {
  it("returns a compare array when prevPeriod is requested", () => {
    const card: ChartCard = { ...baseCard, compare: "prevPeriod", range: "7d" };
    const r = buildSeries(card, fakeBundle());
    if (r.kind !== "area") throw new Error();
    expect(Array.isArray(r.compare)).toBe(true);
  });
});
