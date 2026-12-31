import { expect, test } from "vitest";
import { readInsights } from "@/lib/intelligence/current";
import { buildActionItems } from "@/lib/intelligence/actions";
import { diagnoseFunnel, funnelWeeks, pendingFunnel } from "@/lib/intelligence/funnel";
import type { Anomaly } from "@/lib/intelligence/anomaly";
import type { AnalyticsDay } from "@/lib/store/paths";

function row(day: string, search: number, app = 0): AnalyticsDay {
  return {
    day, downloadsProcessed: day, downloads: search + app,
    bySource: { "App Store search": search, "App referrer": app },
    impressions: 0, pageViews: 0, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0,
  };
}

function series() {
  const prior = ["11-03", "11-10", "11-17", "11-24", "12-01", "12-08", "12-15", "12-22"]
    .map((date, i) => row("2026-" + date, i % 4 === 3 ? 1 : 2, i % 2));
  return [...prior, row("2026-12-28", 77), {
    ...row("2026-12-29", 2, 4), searchDownloadPages: { list: 2, product: 0, other: 0 },
    impressions: 97, pageViews: 10, discoveryProcessed: "2026-12-30",
  }];
}

async function detail(rows: AnalyticsDay[], changes: Partial<Anomaly> = {}, day = "2026-12-31", countFrom?: string) {
  const anomaly = {
    day: "2026-12-29", metric: "downloads", appId: "12", value: 6, baseline: 2.25, weekdayCount: 8,
    direction: "spike", z: 3, nearRelease: false, cause: "Unverified", ...changes,
  };
  const saved = { generatedAt: day, apps: { "12": {
    name: "Example", opportunities: [], anomaly, countFrom,
    forecast: { soFar: 42, projected: 60 }, funnel: pendingFunnel(),
  } } };
  const reader = { readJson: async <T>(key: string, fallback: T) => (
    key === "data/insights.json" ? saved : key.includes("/analytics/") ? rows : fallback
  ) as T };
  const value = await readInsights(reader, { apps: { "12": {
    hidden: false, archived: false, keywords: [], countFrom,
  } } });
  // Each monthly file returns the same rolling rows to catch double counting.
  return buildActionItems(value)[0]?.detail;
}

test("a daily alert compares the observed sources across both months and separates Search paths", async () => {
  const s = await detail(series());
  expect(s).toContain("App referrals 0.5 → 4");
  expect(s).toContain("Search 1.75 → 2");
  expect(s).toContain("Results list 2 · Product page 0");
  expect(s).toContain("97 impressions");
  expect(s).toContain("10 page views across all pages");
});

test("a reported zero can lose a source while traffic is pending and undated days stay excluded", async () => {
  const rows = series();
  rows[0] = { ...row(rows[0].day, 0), downloadsProcessed: undefined };
  rows[9] = row(rows[9].day, 0);
  const s = await detail(rows, { value: 0, baseline: 16 / 7, weekdayCount: 7, direction: "drop" });
  expect(s).toContain("Search 1.71 → 0");
  expect(s).toContain("App referrals 0.57 → 0");
  expect(s).toContain("Discovery data pending or unavailable");
  expect(s).not.toContain("0 impressions");
  expect(s).not.toContain("Results list");
});

test("Discovery zeros require a reported date and cannot come from a later or contested delivery", async () => {
  const rows = series();
  rows[9] = { ...row(rows[9].day, 6), discoveryProcessed: "2026-12-30" };
  expect(await detail(rows)).not.toContain("0 impressions");
  rows[9].discoveryReported = true;
  expect(await detail(rows)).toContain("0 impressions");
  rows[9].discoveryProcessed = "2027-01-01";
  expect(await detail(rows)).not.toContain("0 impressions");
  rows[9].discoveryProcessed = "2026-12-30";
  rows[9].impressions = -1;
  expect(await detail(rows)).not.toContain("-1 impressions");
});

test("only distinct dated download rows matching the alert can supply its detail", async () => {
  const rows = series();
  for (const bad of [
    [...rows, rows[9]], rows.slice(0, -1), [...rows.slice(0, -1), row(rows[9].day, 1)],
    [...rows.slice(0, -1), { ...rows[9], downloadsProcessed: "2027-01-01" }],
    [...rows.slice(0, -1), { ...rows[9], downloadsPending: true as const }],
  ]) expect(await detail(bad)).not.toContain("97 impressions");
  rows[9] = { ...row(rows[9].day, 0), downloadsProcessed: undefined };
  expect(await detail(rows, { value: 0 })).not.toContain("Discovery");
});

test("stale or absent baseline fields, duplicate history and broken sources suppress comparisons", async () => {
  const rows = series();
  for (const changes of [{ weekdayCount: undefined }, { weekdayCount: 7 }, { baseline: 2.2 }]) {
    const s = await detail(rows, changes);
    expect(s).toContain("Search 2");
    expect(s).not.toContain(" → ");
  }
  rows[1] = { ...rows[1], day: rows[0].day };
  expect(await detail(rows)).not.toContain(" → ");
  const unknown = series();
  unknown[1].bySource = { "untrusted label": 3 };
  expect(await detail(unknown)).not.toContain(" → ");
  unknown[9].bySource = { "untrusted label": 6 };
  const s = await detail(unknown);
  expect(s).not.toContain("untrusted label");
  expect(s).not.toContain("Results list");
  expect(s).toContain("97 impressions");
});

test("a partial page split never turns a Search download into a product page visit", async () => {
  const rows = series();
  rows[9].searchDownloadPages = { list: 0, product: 1, other: 0 };
  expect(await detail(rows)).not.toContain("Results list");
  rows[9].searchDownloadPages.other = 1;
  expect(await detail(rows)).toContain("Results list 0 · Product page 1 · Other 1");
});

test("an ownership boundary excludes older observations and the year changes at a month boundary", async () => {
  const s = await detail(series(), { weekdayCount: 4 }, "2027-01-01", "2026-12-01");
  expect(s).toContain("Search 1.75 → 2");
  const prior = await detail(series(), {}, "2026-12-31", "2026-12-01");
  expect(prior).not.toContain(" → ");
  expect(await detail(series(), { weekdayCount: 4 }, "2026-12-31", "2026-12-01")).toContain("Search 1.75 → 2");
});

test("a failed November read leaves December evidence and stale Search alert protection intact", async () => {
  const rows = Array.from({ length: 14 }, (_, i) => {
    const n = i < 7 ? 4 : 2;
    const search = { impressions: n * 10, pageViews: n * 2 };
    return {
      ...row("2026-12-" + (15 + i), n), ...search,
      trafficBySource: { "App Store search": search },
    };
  });
  const day = "2026-12-31";
  const { funnelToday, funnelBaseline } = funnelWeeks(rows, day);
  const funnel = diagnoseFunnel(funnelToday, funnelBaseline, "2026-12-28");
  expect(funnel.leak).toBe("search_visibility");
  const anomaly = {
    day: "2026-12-29", metric: "downloads", appId: "12", value: 6, baseline: 3, weekdayCount: 4,
    direction: "spike", z: 3, nearRelease: false, cause: "Unverified",
  };
  const saved = { generatedAt: day, apps: { "12": {
    name: "Example", opportunities: [], anomaly, funnel, forecast: { soFar: 42, projected: 60 },
  } } };
  const december: AnalyticsDay[] = [...rows, row("2026-12-01", 3), row("2026-12-08", 3), row(anomaly.day, 6)];
  december[13].bySource = { "App Store browse": 2 };
  const reader = { readJson: async <T>(key: string, fallback: T) => {
    if (key === "data/12/analytics/2026-11.json") throw Error("offline");
    return (key === "data/insights.json" ? saved : key.includes("/analytics/") ? december : fallback) as T;
  } };
  const items = buildActionItems(await readInsights(reader, { apps: {} }));
  expect(items.map(i => i.kind)).toEqual(["anomaly_spike"]);
  expect(items[0].detail).toContain("Search 6");
  expect(items[0].detail).not.toContain(" → ");
});
