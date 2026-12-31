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

it("compares the same unranked keyword with its own former position", () => {
  const raw = fakeBundle();
  const watch = { day: raw.today, term: "game", country: "us", rank: null };
  const prior = { ...watch, day: "2026-05-15", rank: 7 };
  raw.keywords["1"] = [watch, { ...prior, country: "ca", rank: 11 }, prior, { ...prior, term: "other", rank: 2 }];
  raw.keywords["2"] = [{ ...prior, rank: 1 }];
  const card = { ...baseCard, appIds: "all", metric: "keywordRank", compare: "prevPeriod" } as const;
  expect(buildSeries(card, raw)).toEqual({
    kind: "area", points: [], compare: [{ day: raw.today, value: 7 }],
  });
  raw.keywords["1"].push({ ...watch, country: "ca" });
  expect(buildSeries(card, raw)).toEqual({ kind: "area", points: [], compare: [], unranked: [raw.today] });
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
  it("only compares downloads and traffic for matched app days", () => {
    const bundle = fakeBundle();
    const row = { day: "2026-05-22", impressions: 100, pageViews: 10, sessions: 60, downloads: 2,
      activeDevices: 50, deletions: 0, crashes: 0, bySource: {} };
    bundle.analytics["1"] = [row, { ...row, day: "2026-05-21", impressions: 0, pageViews: 0, downloads: 5 }];
    const r = buildSeries({ ...baseCard, viz: "funnel", appIds: ["1"], range: "7d" }, bundle);
    if (r.kind !== "funnel") throw new Error();
    expect(r.pendingDays).toBe(1);
    expect(r.stages[2]).toMatchObject({ value: 2, rate: 0.2 });
  });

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
    expect(r.stages.map((s) => s.label)).toEqual(["Impressions", "Page views", "First downloads"]);
    expect(r.pendingDays).toBe(1);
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

describe("calendar buckets", () => {
  const analytics = (day: string, value: number) => ({
    day, impressions: value, pageViews: value, downloads: value, bySource: { Search: value },
    sessions: 0, activeDevices: 0, deletions: 0, crashes: 0,
  });

  it("uses the Discovery processing date independently of the Downloads report", () => {
    const raw = fakeBundle();
    const row = { ...analytics("2026-05-21", 100), pageViews: 10, downloads: 7, discoveryProcessed: "2026-05-23" };
    raw.analytics["1"] = [row];
    const chart = (metric: ChartCard["metric"]) => buildSeries({ ...baseCard, metric }, raw);
    expect(chart("downloads")).toMatchObject({ points: [{ day: row.day, value: 7 }] });
    for (const metric of ["impressions", "pageViews", "convPageToInstall", "convImpressionToPage"] as const) {
      expect(chart(metric)).toMatchObject({ points: [] });
    }
    raw.today = "2026-05-23";
    expect(chart("impressions")).toMatchObject({ points: [{ day: row.day, value: 100 }] });
    expect(chart("convImpressionToPage")).toMatchObject({ points: [{ day: row.day, value: 0.1 }] });
    raw.analytics["1"] = [{ ...row, discoveryProcessed: "2026-05-19" }];
    expect(chart("impressions")).toMatchObject({ points: [] });
  });

  function calendarBundle(): RawBundle {
    const raw = fakeBundle();
    raw.today = "2026-07-01";
    raw.analytics["1"] = [
      analytics("2026-06-29", 10), analytics("2026-06-30", 20), analytics("2026-07-01", 30),
    ];
    return raw;
  }

  it("uses Monday weeks and month boundaries while preserving provider days", () => {
    const raw = calendarBundle();
    const card = { ...baseCard, viz: "bar", metric: "impressions" } as const;
    expect(buildSeries({ ...card, bucket: "week" }, raw)).toEqual({
      kind: "bar", points: [{ day: "2026-06-29", value: 60 }],
    });
    expect(buildSeries({ ...card, bucket: "month" }, raw)).toEqual({
      kind: "bar", points: [{ day: "2026-06-25", value: 30 }, { day: "2026-07-01", value: 30 }],
    });
    expect(buildSeries(card, raw)).toEqual({
      kind: "bar", points: [
        { day: "2026-06-29", value: 10 }, { day: "2026-06-30", value: 20 }, { day: "2026-07-01", value: 30 },
      ],
    });
  });

  it("clips calendar weeks to the chosen range without inventing missing weeks", () => {
    const raw = calendarBundle();
    raw.analytics["1"].push(analytics("2026-06-01", 100), analytics("2026-06-03", 2), analytics("2026-07-02", 200));
    expect(buildSeries({ ...baseCard, range: "30d", bucket: "week" }, raw)).toEqual({
      kind: "area", points: [{ day: "2026-06-02", value: 2 }, { day: "2026-06-29", value: 60 }],
    });
  });

  it.each([
    ["2026-03-28", "2026-03-29T21:59:59Z", "2026-03-29T22:00:00Z", "2026-03-30"],
    ["2026-10-24", "2026-10-25T22:59:59Z", "2026-10-25T23:00:00Z", "2026-10-26"],
  ])("groups Berlin review instants over the clock change after %s", (sat, before, after, monday) => {
    const raw = calendarBundle();
    raw.today = monday;
    raw.reviews["1"] = [
      { id: "0", createdDate: sat, responded: true },
      { id: "1", createdDate: before, responded: true },
      { id: "2", createdDate: after, responded: true },
      { id: "3", createdDate: monday, responded: false },
    ];
    const result = buildSeries({ ...baseCard, bucket: "week", metric: "responseRate" }, raw);
    if (result.kind !== "area") throw new Error();
    expect(result.points.map(p => p.value)).toEqual([1, 0.5]);
    expect(result.points[1].day).toBe(monday);
  });

  it.each(["day", "week"] as const)("pairs downloads with Discovery before summing by %s", (bucket) => {
    const raw = calendarBundle();
    const complete = { ...analytics(raw.today, 10), downloads: 2 };
    const missing = { ...analytics(raw.today, 0), downloads: 5 };
    raw.analytics["1"] = [complete];
    if (bucket === "day") raw.analytics["2"] = [missing];
    else raw.analytics["1"].push({ ...missing, day: "2026-06-30" });
    const card = { ...baseCard, bucket, appIds: "all" } as const;
    const day = bucket === "day" ? raw.today : "2026-06-29";
    expect(buildSeries(card, raw)).toEqual({ kind: "area", points: [{ day, value: 7 }] });
    expect(buildSeries({ ...card, metric: "convPageToInstall" }, raw)).toEqual({
      kind: "area", points: [{ day, value: 0.2 }],
    });
  });

  it("keeps Discovery rates visible while downloads are pending", () => {
    const raw = calendarBundle();
    raw.analytics["1"] = [{ ...analytics(raw.today, 10), pageViews: 2, downloads: 0, downloadsPending: true }];
    expect(buildSeries({ ...baseCard, metric: "convImpressionToPage" }, raw)).toEqual({
      kind: "area", points: [{ day: raw.today, value: 0.2 }],
    });
    expect(buildSeries({ ...baseCard, metric: "convPageToInstall" }, raw)).toEqual({ kind: "area", points: [] });
  });

  it("shows a reported zero and keeps direct downloads in a covered week", () => {
    const raw = calendarBundle();
    raw.analytics["1"] = [
      { ...analytics("2026-06-29", 10), downloads: 2 },
      { ...analytics("2026-06-30", 0), downloads: 5 },
      { ...analytics(raw.today, 0), discoveryReported: true, downloads: 1 },
    ];
    for (const metric of ["impressions", "pageViews"] as const) {
      expect(buildSeries({ ...baseCard, metric }, raw)).toEqual({
        kind: "area", points: [{ day: "2026-06-29", value: 10 }, { day: raw.today, value: 0 }],
      });
    }
    const card = { ...baseCard, metric: "convPageToInstall" } as const;
    expect(buildSeries(card, raw)).toEqual({ kind: "area", points: [{ day: "2026-06-29", value: 0.2 }] });
    expect(buildSeries({ ...card, bucket: "week" }, raw)).toEqual({
      kind: "area", points: [{ day: "2026-06-29", value: 0.3 }],
    });
  });

  it("combines counts before dividing and skips unreported downloads", () => {
    const raw = calendarBundle();
    raw.analytics["1"][0].downloads = 9;
    raw.analytics["1"][1].downloads = 0;
    raw.analytics["1"][1].downloadsProcessed = raw.today;
    raw.analytics["1"][2].downloadsPending = true;
    raw.analytics["2"] = [{ ...analytics("2026-07-01", 70), downloads: 1 }];
    const card = { ...baseCard, metric: "convPageToInstall", bucket: "week", appIds: "all" } as const;
    expect(buildSeries(card, raw)).toEqual({ kind: "area", points: [{ day: "2026-06-29", value: 0.1 }] });
    const lines = buildSeries({ ...card, viz: "multiLine" }, raw);
    if (lines.kind !== "multiLine") throw new Error();
    expect(lines.series.map(s => s.points.map(p => p.value))).toEqual([[0.3], [1 / 70]]);
  });

  it("uses each app's last rating snapshot and weights by its ending count", () => {
    const raw = calendarBundle();
    raw.ratings["1"] = [{ day: raw.today, count: 8, avg: 4 }, { day: "2026-06-29", count: 5, avg: 2 }];
    raw.ratings["2"] = [{ day: "2026-06-30", count: 2, avg: 5 }, { day: raw.today, count: 0, avg: 0 }];
    const card = { ...baseCard, appIds: "all", bucket: "week" } as const;
    expect(buildSeries({ ...card, metric: "ratingsCount" }, raw)).toEqual({
      kind: "area", points: [{ day: "2026-06-29", value: 10 }],
    });
    expect(buildSeries({ ...card, metric: "avgRating" }, raw)).toEqual({
      kind: "area", points: [{ day: "2026-06-29", value: 4.2 }],
    });
  });

  it("uses the last rank per app, term and country, including an unranked last check", () => {
    const raw = calendarBundle();
    const rank = { term: "game", country: "us", rank: 7, day: "2026-06-29" };
    raw.keywords["1"] = [
      { ...rank, day: "2026-07-01", rank: 5 }, rank, { ...rank, country: "ca" },
      { ...rank, day: "2026-06-30", country: "ca", rank: null },
    ];
    expect(buildSeries({ ...baseCard, metric: "keywordRank", bucket: "week" }, raw)).toEqual({
      kind: "area", points: [{ day: "2026-06-29", value: 5 }],
    });
  });

  it("groups breakdowns and small multiples using the same period starts", () => {
    const raw = calendarBundle();
    raw.sales["1"] = raw.sales["1"].map((r, i) => ({ ...r, day: raw.analytics["1"][i].day }));
    const card = { ...baseCard, viz: "stackedArea", bucket: "week" } as const;
    const value = (config: ChartCard) => {
      const data = buildSeries(config, raw);
      if (!("series" in data)) throw new Error();
      return data.series[0].points;
    };
    expect(value({ ...card, breakdown: "source" })).toEqual([{ day: "2026-06-29", value: 60 }]);
    expect(value({ ...card, breakdown: "country" })).toEqual([{ day: "2026-06-29", value: 36 }]);
    expect(value({ ...card, viz: "smallMultiples" })).toEqual([{ day: "2026-06-29", value: 60 }]);
  });

  it("uses the same unattributed sales fallback as the total when an app has no analytics", () => {
    const raw = fakeBundle();
    const card: ChartCard = { ...baseCard, bucket: "week", appIds: ["1", "2"] };
    const total = buildSeries(card, raw);
    expect(total).toEqual({ kind: "area", points: [{ day: "2026-05-18", value: 40 }] });
    const data = buildSeries({ ...card, viz: "stackedArea", breakdown: "source" }, raw);
    expect(data).toEqual({ kind: "stackedArea", series: [
      { key: "Unattributed", label: "Unattributed", points: [{ day: "2026-05-18", value: 40 }] },
    ] });
  });

  it("ignores an undated zero for installs while retaining its independent page traffic", () => {
    const raw = fakeBundle();
    const card = { ...baseCard, bucket: "week" } as const;
    const points = [{ day: "2026-05-18", value: 36 }];
    const traffic = { ...analytics(raw.today, 100), pageViews: 10, downloads: 0, bySource: {} };
    for (const row of [traffic, { ...traffic, downloads: 26, downloadsProcessed: "2026-05-23" }]) {
      raw.analytics["1"] = [row];
      expect(buildSeries(card, raw)).toEqual({ kind: "area", points });
      expect(buildSeries({ ...card, viz: "stackedArea", breakdown: "source" }, raw)).toEqual({
        kind: "stackedArea", series: [{ key: "Unattributed", label: "Unattributed", points }],
      });
      expect(buildSeries({ ...baseCard, metric: "convImpressionToPage" }, raw))
        .toEqual({ kind: "area", points: [{ day: raw.today, value: 0.1 }] });
      expect(buildSeries({ ...baseCard, metric: "convPageToInstall" }, raw)).toEqual({ kind: "area", points: [] });
      expect(buildSeries({ ...baseCard, viz: "funnel" }, raw)).toMatchObject({ pendingDays: 1 });
    }
  });

  it("uses sales only until an app has its first confirmed analytics download row", () => {
    const raw = fakeBundle();
    raw.analytics["1"] = [{ ...analytics(raw.today, 0), discoveryReported: true, downloadsPending: true }];
    const card = { ...baseCard, bucket: "week" } as const;
    const bySource = { ...card, viz: "stackedArea", breakdown: "source" } as const;
    const points = [{ day: "2026-05-18", value: 36 }];
    expect(buildSeries(card, raw)).toEqual({ kind: "area", points });
    expect(buildSeries(bySource, raw)).toEqual({ kind: "stackedArea", series: [
      { key: "Unattributed", label: "Unattributed", points },
    ] });
    raw.analytics["1"].push({ ...analytics("2026-05-20", 0), downloadsProcessed: "2026-05-21", bySource: {} });
    expect(buildSeries(baseCard, raw)).toEqual({ kind: "area", points: [{ day: "2026-05-20", value: 0 }] });
    expect(buildSeries(bySource, raw)).toEqual({ kind: "stackedArea", series: [] });
  });

  it("keeps downloads with undisclosed sources without mutating stored rows", () => {
    const raw = calendarBundle();
    raw.analytics["1"][0].bySource = {};
    raw.analytics["1"][1].bySource = { Search: 12, Unattributed: 3 };
    const data = buildSeries({ ...baseCard, viz: "stackedArea", breakdown: "source", bucket: "week" }, raw);
    if (data.kind !== "stackedArea") throw new Error();
    expect(data.series.find(s => s.key === "Unattributed")?.points).toEqual([{ day: "2026-06-29", value: 18 }]);
    expect(data.series.find(s => s.key === "Search")?.points).toEqual([{ day: "2026-06-29", value: 42 }]);
    expect(raw.analytics["1"][0].bySource).toEqual({});
  });

  it("omits a pending download report even if source counts are present", () => {
    const raw = calendarBundle();
    raw.analytics["1"][1].downloadsPending = true;
    raw.analytics["1"][1].bySource = { Search: 500, Web: 200 };
    const data = buildSeries({ ...baseCard, viz: "stackedArea", breakdown: "source", bucket: "week" }, raw);
    expect(data).toEqual({ kind: "stackedArea", series: [
      { key: "Search", label: "Search", points: [{ day: "2026-06-29", value: 40 }] },
    ] });
  });

  it("distinguishes confirmed zero downloads from pending rows and missing reports", () => {
    const raw = calendarBundle();
    raw.analytics["1"] = [
      { ...analytics("2026-06-30", 25), downloads: 0, downloadsProcessed: raw.today },
      { ...analytics(raw.today, 4), downloads: 0, downloadsPending: true },
    ];
    expect(buildSeries(baseCard, raw)).toEqual({ kind: "area", points: [{ day: "2026-06-30", value: 0 }] });
    expect(buildSeries({ ...baseCard, metric: "crashes" }, raw)).toEqual({ kind: "area", points: [] });
    raw.analytics["1"] = [{ ...analytics(raw.today, 0), downloads: 7 }];
    expect(buildSeries({ ...baseCard, metric: "impressions" }, raw)).toEqual({ kind: "area", points: [] });
    raw.ratings["1"] = [{ day: raw.today, count: 0, avg: 0 }];
    expect(buildSeries({ ...baseCard, metric: "ratingsCount" }, raw)).toEqual({ kind: "area", points: [] });
  });

  it("aligns prior days before grouping, even across a partial first month", () => {
    const raw = calendarBundle();
    raw.analytics["1"].push(analytics("2026-06-17", 500), analytics("2026-06-18", 2),
      analytics("2026-06-23", 3), analytics("2026-06-24", 8));
    expect(buildSeries({ ...baseCard, compare: "prevPeriod", bucket: "month" }, raw)).toEqual({
      kind: "area", points: [{ day: "2026-06-25", value: 30 }, { day: "2026-07-01", value: 30 }],
      compare: [{ day: "2026-06-25", value: 5 }, { day: "2026-07-01", value: 8 }],
    });
  });

  it("keeps the calendar heatmap daily and a funnel range-wide for old saved cards", () => {
    const raw = calendarBundle();
    for (const viz of ["heatmap", "funnel"] as const) {
      expect(buildSeries({ ...baseCard, viz, bucket: "week" }, raw)).toEqual(buildSeries({ ...baseCard, viz }, raw));
    }
  });

  it("uses the last available active-device snapshot for each app", () => {
    const raw = calendarBundle();
    raw.analytics["1"][0].activeDevices = 8;
    raw.analytics["1"][2].activeDevices = 4;
    raw.analytics["2"] = [{ ...analytics("2026-06-30", 30), activeDevices: 3 }];
    expect(buildSeries({ ...baseCard, appIds: "all", metric: "activeDevices", bucket: "week" }, raw)).toEqual({
      kind: "area", points: [{ day: "2026-06-29", value: 7 }],
    });
  });

  it("does not offer an artificial period before all available history", () => {
    expect(buildSeries({ ...baseCard, range: "all", compare: "prevPeriod", bucket: "month" }, calendarBundle())).toEqual({
      kind: "area", points: [{ day: "2026-06-01", value: 30 }, { day: "2026-07-01", value: 30 }],
    });
  });

  it("weights each aligned prior group by impressions across the year boundary", () => {
    const raw = calendarBundle();
    raw.today = "2027-01-03";
    raw.analytics["1"] = [
      { ...analytics("2026-12-21", 100), pageViews: 9 },
      { ...analytics("2026-12-24", 10), pageViews: 2 },
      { ...analytics("2026-12-31", 1), pageViews: 1 },
      { ...analytics("2027-01-01", 99), pageViews: 9 },
    ];
    const card = { ...baseCard, metric: "convImpressionToPage", bucket: "week", compare: "prevPeriod" } as const;
    expect(buildSeries(card, raw)).toEqual({
      kind: "area", points: [{ day: "2026-12-28", value: 0.1 }], compare: [{ day: "2026-12-28", value: 0.1 }],
    });
  });
});
