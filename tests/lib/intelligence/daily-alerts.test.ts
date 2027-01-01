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

test("January source notes use the December alert window and suppress a stale four-week comparison", async () => {
  const rows = series();
  expect(await detail(rows, {}, "2027-01-01")).toContain("Search 1.75 → 2");
  const stale = await detail(rows, { weekdayCount: 4 }, "2027-01-01");
  expect(stale).toContain("First downloads by source");
  expect(stale).not.toContain(" → ");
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

function quietDay(): AnalyticsDay[] {
  const prior = ["11-03", "11-17", "12-01", "12-08", "12-22"].map((date, index) =>
    row("2026-" + date, [2, 3, 2, 2, 1][index]));
  return [...prior, {
    ...row("2026-12-29", 0), impressions: 159, pageViews: 5, discoveryProcessed: "2026-12-30",
    discoveryReported: true,
    trafficBySource: {
      "App Store search": { impressions: 151, pageViews: 2 },
      "App Store browse": { impressions: 8, pageViews: 3 },
    },
    searchDiscoveryByCountry: {
      US: { impressions: 92, pageViews: 1, productViews: 0 },
      GB: { impressions: 59, pageViews: 1, productViews: 1 },
    },
  } satisfies AnalyticsDay];
}

const drop = { value: 0, weekdayCount: 5, baseline: 2, direction: "drop", z: -Math.sqrt(10) } as const;

test("the largest Search market shows product views and confirmed firsts independently", async () => {
  const rows = quietDay();
  const s = await detail(rows, drop);
  expect(s).toContain("5 earlier Tuesdays with reports was 2");
  expect(s).toContain("US led Search with 92 of 151 impressions · 0 product page views · 0 first downloads");
  expect(s).toContain("5 page views across all pages");
  const last = rows[5];
  rows[5] = { ...last, downloads: 2, bySource: { "App Store search": 2 } };
  const withoutSplit = await detail(rows, { ...drop, value: 2 });
  expect(withoutSplit).toContain("US led Search with 92 of 151 impressions · 0 product page views.");
  rows[5].searchDownloadsByCountry = { US: 1, GB: 1 };
  expect(await detail(rows, { ...drop, value: 2 })).toContain("0 product page views · 1 first download.");
  rows[5].searchDownloadsByCountry = { US: 1 };
  expect(await detail(rows, { ...drop, value: 2 })).not.toContain("0 product page views ·");
});

test("omit a leader for tied, unreconciled, undated or later Search reporting", async () => {
  const rows = quietDay(), d = rows[5];
  const check = (changed: Partial<AnalyticsDay>) => detail([...rows.slice(0, -1), { ...d, ...changed }], drop);
  const tie = {
    US: { impressions: 75, pageViews: 1, productViews: 0 },
    GB: { impressions: 75, pageViews: 1, productViews: 1 },
    CA: { impressions: 1, pageViews: 0, productViews: 0 },
  };
  expect(await check({ searchDiscoveryByCountry: tie })).not.toContain("led Search");
  expect(await check({ searchDiscoveryByCountry: { US: tie.US } })).not.toContain("led Search");
  expect(await check({ discoveryProcessed: undefined })).not.toContain("led Search");
  expect(await check({ discoveryProcessed: "2027-01-01" })).not.toContain("led Search");
});

test("show sensitivity to one first download only when the original weekday alert reproduces", async () => {
  const rows = quietDay();
  expect(await detail(rows, drop)).toContain("One more first download would have cleared this alert");
  rows[5] = row(rows[5].day, 4);
  const spike = { ...drop, direction: "spike", z: Math.sqrt(10), value: 4 } as const;
  expect(await detail(rows, spike)).toContain("One fewer first download would have cleared this alert");
  for (const change of [{ baseline: 1 }, { weekdayCount: 6 }, { z: 7 }, { z: NaN }]) {
    expect(await detail(rows, { ...spike, ...change })).not.toContain("cleared this alert");
  }
  expect(await detail([...rows, rows[1]], spike)).not.toContain("cleared this alert");
  expect(await detail(series())).not.toContain("cleared this alert");
});

test("an alert that survives a change of one download gets no sensitivity note", async () => {
  const prior = quietDay().slice(0, -1).map(d => row(d.day, 5));
  const day = row("2026-12-29", 1);
  const s = await detail([...prior, day], { ...drop, value: 1, baseline: 5, z: -4 });
  expect(s).toContain("1 first download.");
  expect(s).not.toContain("cleared this alert");
});

test("undated country downloads cannot supply a count or an inferred zero alongside verified traffic", async () => {
  for (const country of ["US", "GB"]) {
    const rows = quietDay();
    rows[5] = {
      ...rows[5], downloads: 1, downloadsProcessed: undefined, bySource: { "App Store search": 1 },
      searchDownloadsByCountry: { [country]: 1 },
    };
    const s = await detail(rows, { ...drop, value: 1 });
    expect(s).toContain("US led Search with 92 of 151 impressions · 0 product page views.");
    expect(s).not.toContain("0 product page views ·");
  }
});

async function priority(rows: AnalyticsDay[], changes: Partial<Anomaly> = {}, missingMonth = false) {
  const saved = { generatedAt: "2026-12-31", apps: { "12": {
    name: "Example", opportunities: [], forecast: { soFar: 42, projected: 60 }, funnel: pendingFunnel(),
    anomaly: { ...drop, appId: "12", day: "2026-12-29", metric: "downloads",
      nearRelease: false, cause: "Unverified", ...changes },
  } } };
  const reader = { readJson: async <T>(key: string, fallback: T) => {
    if (missingMonth && key.endsWith("/analytics/2026-11.json")) throw Error("offline");
    return (key === "data/insights.json" ? saved : key.includes("/analytics/") ? rows : fallback) as T;
  } };
  const before = structuredClone(saved);
  const read = () => readInsights(reader, { apps: {} });
  const result = await read();
  expect(await read()).toEqual(result);
  expect(saved).toEqual(before);
  return { alert: result.apps["12"].anomaly, item: buildActionItems(result)[0] };
}

test("a tiny drop cleared by one first download ranks below larger changes even before Discovery", async () => {
  const rows = quietDay().map(r => ({ ...row(r.day, r.downloads), bySource: {} }));
  const { alert, item } = await priority(rows);
  expect(alert?.watchOnly).toBe(true);
  expect(item).toMatchObject({ kind: "anomaly_drop", severity: "opportunity", destination: "app" });
  expect(item.score).toBeLessThan(400);
  expect(item.detail).toContain("One more first download");
  expect(item.detail).toContain("0 first downloads");
  expect(item.detail).toContain("Discovery data pending");
});

test("incomplete or disputed data cannot lower priority or reuse a cached watch flag", async () => {
  const rows = quietDay();
  const cached = { watchOnly: true as const };
  for (const result of [
    await priority(rows, { ...cached, z: -3 }),
    await priority([...rows, rows[1]], cached),
    await priority([...rows, { ...rows[2], downloadsPending: true }], cached),
    await priority([...rows, { ...row("2026-12-15", 0), downloadsPending: true }], cached),
    await priority([...rows, { ...row("2026-12-15", 0), downloadsProcessed: "2027-01-01" }], cached),
    await priority(rows, cached, true),
    await priority([...rows.slice(0, -1), { ...rows[5], downloadsProcessed: "2027-01-01" }], cached),
    await priority([{ ...rows[0], downloadsProcessed: undefined, bySource: {} }, ...rows.slice(1)], cached),
    await priority(rows.slice(0, -1), { ...cached, cause: "" }),
  ]) {
    expect(result.alert?.watchOnly).toBeUndefined();
    expect(result.item.severity).toBe("critical");
  }
});

test("a large drop stays critical even when one more first download would clear the threshold", async () => {
  const rows = quietDay().slice(1).map((r, i) => row(r.day, [70, 130, 70, 130, 25][i]));
  const { item } = await priority(rows, { baseline: 100, weekdayCount: 4, value: 25, z: -2.5 });
  expect(item.detail).toContain("One more first download");
  expect(item.severity).toBe("critical");
});

test("a cached alert for a different app cannot supply detail or a priority", async () => {
  const { alert, item } = await priority(quietDay(), { appId: "99", watchOnly: true });
  expect(alert).toBeNull();
  expect(item).toBeUndefined();
});

test("an older Discovery row alone contributes no download evidence", async () => {
  const rows: AnalyticsDay[] = [...quietDay(), { ...row("2026-12-15", 0), downloadsProcessed: undefined, discoveryReported: true }];
  expect((await priority(rows)).alert?.watchOnly).toBe(true);
});

test("older positive counts need reconciled sources, and the placeholder for a missing delivery stays excluded", async () => {
  const rows = quietDay();
  rows[0].downloadsProcessed = undefined;
  rows.push({ ...row("2026-12-15", 0), downloadsProcessed: undefined, downloadsPending: true, discoveryReported: true });
  const result = await priority(rows);
  expect(result.alert?.watchOnly).toBe(true);
  expect(result.item.detail).toContain("5 earlier Tuesdays");
  expect(result.item.detail).toContain("1 earlier weekday excluded");
  expect(result.item.detail).toContain("One more first download");
  rows[0].bySource = { "App referrer": 777 };
  expect((await priority(rows)).item.severity).toBe("critical");
});
