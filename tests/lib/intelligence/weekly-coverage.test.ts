import { expect, test } from "vitest";
import { addDays } from "@/lib/dates";
import { buildActionItems } from "@/lib/intelligence/actions";
import { readInsights } from "@/lib/intelligence/current";
import { diagnoseFunnel, funnelThrough, funnelWeeks, weeklyCoverage } from "@/lib/intelligence/funnel";
import type { Insights } from "@/lib/intelligence/engine";

const day = "2027-01-08";
const through = funnelThrough(day);

// Five days in one week, a different weekday in the other. The two sets never overlap.
function days() {
  const reported = new Set([0, 1, 2, 3, 6, 12]);
  return Array.from({ length: 14 }, (_, i) => {
    const date = addDays(through, i - 13);
    const downloads = reported.has(i) ? (i === 0 ? 2 : 1) : 0;
    const impressions = i < 7 ? 35 : 12;
    return {
      day: date, impressions, pageViews: 5, downloads, downloadsProcessed: downloads ? date : undefined,
      bySource: { "App Store search": downloads },
      trafficBySource: { "App Store search": { impressions, pageViews: 5 } },
    };
  });
}
function inspect(rows: Parameters<typeof funnelWeeks>[0]) {
  const split = funnelWeeks(rows, day);
  return diagnoseFunnel(split.funnelToday, split.funnelBaseline, through);
}
const full = () => days().map(row => ({ ...row, downloadsProcessed: row.day }));
const example = (funnel: ReturnType<typeof inspect>, name = "One") => ({
  name, opportunities: [], forecast: { soFar: 10, projected: 20, band: { low: 10, high: 30 } }, anomaly: null, funnel,
});

test("disjoint download weeks keep traffic, never an install rate or a ranked loss", () => {
  const funnel = inspect(days().reverse());
  expect(weeklyCoverage(funnel)).toBe("partial");
  expect(funnel.comparison?.coverage).toEqual({ prior: 5, current: 1 });
  expect(funnel.comparison?.matched).toEqual({ days: 0, prior: 0, current: 0 });
  expect(funnel.comparison?.traffic?.search).toEqual({ prior: 245, current: 84 });
  expect(funnel.rates).toMatchObject({ pvd: null, baselinePvd: null });
  expect(funnel.leak).toBe("none");
  expect(funnel.message).toMatch(/5 of 7.*1 of 7/);
  expect(funnel.message).not.toContain("went from");
  const apps = { "12": example(funnel), "14": example(inspect(full()), "Two") };
  expect(buildActionItems({ generatedAt: day, apps }).map(a => a.appId)).toEqual(["14"]);
});

test("compares only matching weekdays even across the year boundary", () => {
  const rows = days();
  // First date of week two has a confirmed zero. Day two of week two is
  // a positive on a legacy row. Neither week includes both missing dates.
  rows[7].downloadsProcessed = rows[7].day;
  rows[8].downloads = 2;
  rows[8].bySource["App Store search"] = 2;
  const partial = inspect(rows.reverse());
  expect(partial.comparison?.matched).toEqual({
    days: 2, prior: 3, current: 2,
    search: { impressions: { prior: 70, current: 24 } },
  });
  expect(partial.comparison?.coverage).toEqual({ prior: 5, current: 3 });
  expect(partial.rates.pvd).toBeNull();
  expect(partial.leak).toBe("none");
  expect(inspect(full()).comparison?.matched).toMatchObject({
    days: 7, prior: 6, current: 1, search: { downloads: { prior: 6, current: 1 } },
  });
  expect(inspect(rows.slice(1)).comparison).toBeUndefined();
});

test("one complete week uses only the days present in the other", () => {
  const rows = days();
  for (const r of rows.slice(7)) r.downloadsProcessed = r.day;
  expect(inspect(rows).comparison?.matched).toEqual({
    days: 5, prior: 6, current: 0,
    otherSources: {
      browse: { prior: 0, current: 0 }, app: { prior: 0, current: 0 },
      web: { prior: 0, current: 0 }, other: { prior: 0, current: 0 },
    },
    search: { impressions: { prior: 175, current: 60 }, downloads: { prior: 6, current: 0 } },
  });
  for (const r of rows.slice(0, 7)) {
    r.downloads = 0;
    r.bySource["App Store search"] = 0;
    r.downloadsProcessed = undefined;
  }
  expect(inspect(rows).comparison?.matched).toEqual({ days: 0, prior: 0, current: 0 });
});

// Two matched weekdays, including one dated zero. Two Search firsts move
// from results to the product page while the number on other pages holds.
function paired(): Parameters<typeof funnelWeeks>[0] {
  const rows = days();
  rows[7].downloadsProcessed = rows[7].day;
  rows[8].downloadsProcessed = rows[8].day;
  rows[8].downloads = 3;
  rows[8].bySource["App Store search"] = 3;
  return rows.map((row, i) => ({
    ...row, searchDownloadPages: {
      list: i === 0 ? 2 : 0, product: i === 8 ? 2 : 0, other: i === 1 || i === 8 ? 1 : 0,
    },
  }));
}

test("Search uses the exact matched dates and shows page shifts even with equal firsts", () => {
  const rows = paired();
  rows[0].downloads = 6;
  rows[0].bySource = { "App Store search": 2, "App Store browse": 4 };
  rows[7].bySource = {};
  rows[7].trafficBySource = { "App Store browse": { impressions: 12, pageViews: 5 } };
  rows[12].downloads = 99;
  rows[12].bySource = { "App Store search": 99 };
  rows[12].impressions = 900;
  rows[12].trafficBySource = { "App Store search": { impressions: 900, pageViews: 5 } };
  const funnel = inspect(rows.reverse());
  expect(funnel.comparison?.matched).toEqual({
    days: 2, prior: 7, current: 3,
    otherSources: {
      browse: { prior: 4, current: 0 }, app: { prior: 0, current: 0 },
      web: { prior: 0, current: 0 }, other: { prior: 0, current: 0 },
    },
    search: {
      impressions: { prior: 70, current: 12 }, downloads: { prior: 3, current: 3 },
      pages: {
        list: { prior: 2, current: 0 }, product: { prior: 0, current: 2 }, other: { prior: 1, current: 1 },
      },
    },
  });
  expect(funnel.comparison?.downloads).toBe(102);
  expect(funnel.comparison?.traffic?.impressions).toBe(972);
  expect(funnel.comparison?.traffic?.search).toEqual({ prior: 245, current: 960 });
  expect(funnel.leak).toBe("none");
  expect(funnel.rates.pvd).toBeNull();
});

test("a missing or invalid page split on any matched date suppresses only pages", () => {
  for (const pages of [undefined, { list: 1, product: 0, other: 0 }, { list: -1, product: 1, other: 0 }]) {
    const rows = paired();
    rows[7].searchDownloadPages = pages;
    expect(inspect(rows).comparison?.matched?.search).toEqual({
      impressions: { prior: 70, current: 24 }, downloads: { prior: 3, current: 3 },
    });
  }
});

test("unavailable Search breakdowns never shrink the matched dates or imply zero", () => {
  const rows = paired();
  delete rows[0].trafficBySource;
  const search = inspect(rows).comparison?.matched?.search;
  expect(search?.impressions).toBeUndefined();
  expect(search?.downloads).toEqual({ prior: 3, current: 3 });
  expect(search?.pages?.product).toEqual({ prior: 0, current: 2 });
  delete rows[7].bySource;
  expect(inspect(rows).comparison?.matched).toEqual({ days: 2, prior: 3, current: 3 });
});

test("unreconciled or undated Search firsts leave verified impressions intact", () => {
  for (const value of [-1, 0.5, 1, Number.MAX_SAFE_INTEGER + 1]) {
    const rows = paired();
    rows[0].bySource = { "App Store search": value };
    expect(inspect(rows).comparison?.matched?.search).toEqual({ impressions: { prior: 70, current: 24 } });
  }
  const legacy = paired();
  delete legacy[1].downloadsProcessed;
  expect(inspect(legacy).comparison?.matched?.search).toEqual({ impressions: { prior: 70, current: 24 } });
});

test("matched sums never expose an unsafe count", () => {
  const rows = paired();
  rows[1].impressions = Number.MAX_SAFE_INTEGER;
  rows[1].trafficBySource = { "App Store search": { impressions: rows[1].impressions, pageViews: 5 } };
  const search = inspect(rows).comparison?.matched?.search;
  expect(search?.impressions).toBeUndefined();
  expect(search?.downloads).toEqual({ prior: 3, current: 3 });
  rows[1].downloads = Number.MAX_SAFE_INTEGER;
  expect(inspect(rows).comparison?.matched).toBeUndefined();
});

test("dated zero counts, an undated positive counts, and a bad date cannot prove a zero", () => {
  const rows = days();
  for (const r of rows) r.downloadsProcessed = r.downloads ? undefined : r.day;
  expect(weeklyCoverage(inspect(rows))).toBe("complete");
  expect(inspect(rows).leak).toBe("pageView_to_install");
  for (const invalid of ["2026-02-29", addDays(day, 1), addDays(rows[7].day, -1), ""]) {
    rows[7].downloadsProcessed = invalid;
    expect(weeklyCoverage(inspect(rows))).not.toBe("complete");
  }
  expect(weeklyCoverage(inspect(rows.slice(1)))).toBe("waiting");
});

test("missing Search splits stay unknown, while all-page view counts survive", () => {
  const rows = days();
  rows[7].trafficBySource["App Store search"].pageViews = 0;
  const traffic = inspect(rows).comparison?.traffic;
  expect(traffic?.search).toBeUndefined();
  expect(traffic?.priorViews).toBe(35);
  expect(traffic?.views).toBe(35);
});

test("a January snapshot hides an older weekly comparison while retaining the daily alert", async () => {
  const loss = (end: string) => diagnoseFunnel(
    { impressions: 500, pageViews: 120, downloads: 15 },
    { impressions: 500, pageViews: 90, downloads: 21 }, end,
  );
  const saved: Insights = { generatedAt: "2027-01-01", apps: {
    "12": { ...example(loss("2026-12-27")), anomaly: {
      appId: "12", day: "2026-12-30", value: 1, baseline: 5, metric: "downloads",
      direction: "drop", z: -4, nearRelease: false, cause: "Release timing is unverified",
    } },
    "13": example(loss("2026-12-29")),
  } };
  const result = await readInsights({
    readJson: async <T>(key: string, fallback: T) => key === "data/insights.json" ? saved as T : fallback,
  }, { apps: {} });
  expect(buildActionItems(result).map(a => [a.appId, a.kind])).toEqual([
    ["12", "anomaly_drop"], ["13", "funnel_pvd"],
  ]);
  expect(weeklyCoverage(result.apps["12"].funnel)).toBe("waiting");
  expect(saved.apps["12"].funnel.comparison?.through).toBe("2026-12-27");
});

test("a missing snapshot date cannot certify a cached weekly comparison", async () => {
  const saved = { generatedAt: "", apps: { "12": example(inspect(full())) } };
  const result = await readInsights({ readJson: async <T>() => saved as T }, { apps: {} });
  expect(weeklyCoverage(result.apps["12"].funnel)).toBe("waiting");
  expect(result.apps["12"].forecast).toEqual(saved.apps["12"].forecast);
});

test("an older loss needs evidence, and archived or hidden apps cause no reads", async () => {
  const old = inspect(full());
  delete old.comparison!.coverage;
  const saved: Insights = { generatedAt: day, apps: {
    "12": example(old), "13": example(old), "14": example(old),
  } };
  const keys: string[] = [];
  const read = (rows: ReturnType<typeof days>) => readInsights({
    readJson: async <T>(key: string, fallback: T) => {
      keys.push(key);
      return (key === "data/insights.json" ? saved : key.includes("/analytics/") ? rows : fallback) as T;
    },
  }, { apps: {
    "13": { archived: true, hidden: false, keywords: [] },
    "14": { hidden: true, archived: false, keywords: [] },
  } });
  const result = await read(days());
  expect(Object.keys(result.apps)).toEqual(["12"]);
  expect(keys.filter(k => /data\/(13|14)\//.test(k))).toHaveLength(0);
  expect(weeklyCoverage(result.apps["12"].funnel)).toBe("partial");
  expect(buildActionItems(result)).toHaveLength(0);
  expect(weeklyCoverage((await read([])).apps["12"].funnel)).toBe("waiting");
  expect(weeklyCoverage((await read(full())).apps["12"].funnel)).toBe("complete");
  expect(saved.apps["12"].funnel.comparison?.coverage).toBeUndefined();
});

test("coverage is preserved across snapshots without extra per-app reads", async () => {
  const partial = inspect(paired());
  const legacy = inspect(paired());
  delete legacy.comparison!.matched!.search;
  delete legacy.comparison!.matched!.otherSources;
  let reads = 0;
  const result = await readInsights({
    readJson: async <T>() => {
      reads++;
      return { generatedAt: day, apps: { "12": example(partial), "13": example(legacy) } } as T;
    },
  }, { apps: {} });
  expect(reads).toBe(1);
  expect(result.apps["12"].funnel).toEqual(partial);
  expect(result.apps["13"].funnel.comparison?.matched).toEqual({ days: 2, prior: 3, current: 3 });
});

test("a confirmed zero Discovery day retains a complete Search decline", () => {
  const rows = full().map((row, i) => {
    const impressions = i < 7 ? 100 : i === 13 ? 0 : 50;
    const downloads = impressions / 50;
    const pageViews = impressions / 10;
    return {
      ...row, impressions, downloads, pageViews, discoveryReported: true, discoveryProcessed: row.day,
      bySource: { "App Store search": downloads },
      trafficBySource: impressions ? { "App Store search": { impressions, pageViews } } : undefined,
    };
  });
  const result = inspect(rows);
  expect(result.leak).toBe("search_visibility");
  expect(result.comparison?.search).toEqual({
    prior: { impressions: 700, downloads: 14 }, current: { impressions: 300, downloads: 6 },
  });
  const partial = rows.map((row, i) => i ? row : { ...row, downloads: 0, downloadsProcessed: undefined });
  expect(inspect(partial).comparison?.matched?.search?.impressions).toEqual({ prior: 600, current: 250 });
  const last = rows[13];
  rows[13] = { ...last, trafficBySource: { "App Store search": { impressions: 2, pageViews: 0 } } };
  expect(inspect(rows).comparison?.search).toBeUndefined();
  rows[13] = { ...last, discoveryReported: false };
  expect(inspect(rows).comparison).toBeUndefined();
  rows[13] = { ...last, discoveryProcessed: addDays(day, 1) };
  expect(inspect(rows).comparison).toBeUndefined();
});

test("reconciles all first-download sources on exactly the shared weekdays", () => {
  const rows = paired();
  rows[0].downloads = 6;
  rows[0].bySource = { "App referrer": 4, "App Store browse": 1, Unavailable: 1 };
  rows[1].bySource = { "Institutional purchase": 1 };
  rows[7].bySource = {};
  rows[8].bySource = { "App Store search": 1, "Web referrer": 2 };
  rows[12].downloads = 100;
  rows[12].bySource = { "App referrer": 100 };
  delete rows[0].trafficBySource;
  const c = inspect(rows.reverse()).comparison;
  expect(c?.downloads).toBe(103);
  expect(c?.matched).toEqual({
    days: 2, prior: 7, current: 3, search: { downloads: { prior: 0, current: 1 } },
    otherSources: {
      browse: { prior: 1, current: 0 }, app: { prior: 4, current: 0 },
      web: { prior: 0, current: 2 }, other: { prior: 2, current: 0 },
    },
  });
});

test("incomplete and legacy sources do not shrink the matched cohort", () => {
  const cases: (Record<string, number> | undefined)[] = [undefined, {}, { "Web referrer": 3 }, { Unexpected: 2 }];
  for (const bySource of cases) {
    const rows = paired();
    rows[0].bySource = bySource;
    const matched = inspect(rows).comparison?.matched;
    expect(matched).toMatchObject({ days: 2, prior: 3, current: 3 });
    expect(matched?.otherSources).toBeUndefined();
  }
  const legacy = paired();
  delete legacy[0].downloadsProcessed;
  expect(inspect(legacy).comparison?.matched?.otherSources).toBeUndefined();
});
