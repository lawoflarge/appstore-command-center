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
function inspect(rows: ReturnType<typeof days>) {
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
  expect(partial.comparison?.matched).toEqual({ days: 2, prior: 3, current: 2 });
  expect(partial.comparison?.coverage).toEqual({ prior: 5, current: 3 });
  expect(partial.rates.pvd).toBeNull();
  expect(partial.leak).toBe("none");
  expect(inspect(full()).comparison?.matched).toBeUndefined();
  expect(inspect(rows.slice(1)).comparison).toBeUndefined();
});

test("one complete week uses only the days present in the other", () => {
  const rows = days();
  for (const r of rows.slice(7)) r.downloadsProcessed = r.day;
  expect(inspect(rows).comparison?.matched).toEqual({ days: 5, prior: 6, current: 0 });
  for (const r of rows.slice(0, 7)) {
    r.downloads = 0;
    r.bySource["App Store search"] = 0;
    r.downloadsProcessed = undefined;
  }
  expect(inspect(rows).comparison?.matched).toEqual({ days: 0, prior: 0, current: 0 });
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
  const partial = inspect(days());
  let reads = 0;
  const result = await readInsights({
    readJson: async <T>() => {
      reads++;
      return { generatedAt: day, apps: { "12": example(partial) } } as T;
    },
  }, { apps: {} });
  expect(reads).toBe(1);
  expect(result.apps["12"].funnel).toEqual(partial);
});
