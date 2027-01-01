import { test, expect } from "vitest";
import { diagnoseFunnel, funnelWeeks } from "@/lib/intelligence/funnel";
import { addDays } from "@/lib/dates";

const through = "2026-12-15";

test("flags page-view→install as the leaking stage vs baseline", () => {
  const baseline = { impressions: 1000, pageViews: 300, downloads: 90 }; // 30% / 30%
  const today = { impressions: 1000, pageViews: 300, downloads: 30 };    // 30% / 10%
  const d = diagnoseFunnel(today, baseline, through);
  expect(d.leak).toBe("pageView_to_install");
  expect(d.message).toContain("10.0 first downloads per 100 page views");
  expect(d.message).toContain("2026-12-15");
  expect(d.message).not.toMatch(/conversion|likely|screenshots/i);
});

test("the inclusive 25% boundary holds even with a repeating decimal", () => {
  const prior = { impressions: 100, pageViews: 17, downloads: 4 };
  expect(diagnoseFunnel({ ...prior, downloads: 2 }, prior, through).leak).toBe("pageView_to_install");
  expect(diagnoseFunnel({ ...prior, pageViews: 16, downloads: 2 }, prior, through).leak).toBe("none");
});

test("no leak when within tolerance", () => {
  const b = { impressions: 1000, pageViews: 300, downloads: 90 };
  expect(diagnoseFunnel({ impressions: 1000, pageViews: 300, downloads: 88 }, b, through).leak).toBe("none");
});

test("direct downloads with zero views cannot be a zero conversion rate", () => {
  const current = { impressions: 93, pageViews: 0, downloads: 2 };
  const prior = { impressions: 111, pageViews: 8, downloads: 1 };
  const result = diagnoseFunnel(current, prior, through);
  expect(result.rates.pvd).toBeNull();
  expect(result.leak).toBe("none");
  expect(result.message).not.toMatch(/conversion|0%|icon/i);
});

test("a larger denominator alone and a one-event swing do not justify a listing alert", () => {
  const prior = { impressions: 320, pageViews: 10, downloads: 9 };
  expect(diagnoseFunnel({ impressions: 270, pageViews: 26, downloads: 10 }, prior, through).leak).toBe("none");
  expect(diagnoseFunnel({ ...prior, pageViews: 26, downloads: 8 }, prior, through).leak).toBe("none");
  expect(diagnoseFunnel({ ...prior, downloads: 6 }, prior, through).leak).toBe("none");
  expect(diagnoseFunnel({ ...prior, downloads: 5 }, prior, through).leak).toBe("pageView_to_install");
});

test("a missing or pending day cannot pull an older weekday into either week", () => {
  const day = "2026-04-04";
  const rows = Array.from({ length: 19 }, (_, i) => ({
    day: addDays(day, -i), impressions: 100, pageViews: 10, downloads: i,
  }));
  const split = funnelWeeks(rows, day);
  expect(split.funnelToday).toEqual({ impressions: 700, pageViews: 70, downloads: 42, downloadDays: 7 });
  expect(split.funnelBaseline).toEqual({ impressions: 700, pageViews: 70, downloads: 91, downloadDays: 7 });
  const pending = { funnelToday: null, funnelBaseline: null };
  expect(funnelWeeks(rows.filter((_, i) => i !== 5), day)).toMatchObject({
    ...pending, downloadWindow: { matched: { days: 6 } },
  });
  expect(funnelWeeks(rows.map((r, i) => i === 9 ? { ...r, downloadsPending: true } : r), day)).toEqual(pending);
  expect(funnelWeeks(rows.map((r, i) => i === 11 ? rows[10] : r), day)).toEqual(pending);
  expect(funnelWeeks(rows.map((r, i) => i === 8 ? { ...r, impressions: 0, pageViews: 0 } : r), day)).toMatchObject({
    ...pending, downloadWindow: { matched: { days: 7 } },
  });
  const reported = rows.map((r, i) => i === 8 ? { ...r, impressions: 0, pageViews: 0, discoveryReported: true } : r);
  expect(funnelWeeks(reported, day).funnelToday).toEqual({ impressions: 600, pageViews: 60, downloads: 42, downloadDays: 7 });
  expect(funnelWeeks(rows.slice(0, 14), day)).toMatchObject({
    ...pending, downloadWindow: { matched: { days: 4 } },
  });
  expect(diagnoseFunnel(null, null, through).message).toContain("Waiting");
});

type Rows = Parameters<typeof funnelWeeks>[0];
function searchRows(prior = [5, 7, 4, 5, 8, 10, 11], current = [3, 3, 9, 6, 6, 5, 3]): Rows {
  return [...prior, ...current].map((search, i) => {
    const day = addDays(through, i - 13);
    const impressions = i < 7 ? 100 : 81;
    return {
      day, downloadsProcessed: day, discoveryProcessed: day, downloads: 12, impressions, pageViews: 20,
      bySource: { "App Store search": search, "App referrer": 12 - search },
      trafficBySource: { "App Store search": { impressions, pageViews: 20 } },
    };
  });
}

function inspectSearch(rows: Rows) {
  const { funnelToday, funnelBaseline } = funnelWeeks(rows, addDays(through, 3));
  return diagnoseFunnel(funnelToday, funnelBaseline, through);
}

test("a sustained decline in Search first downloads survives offsetting referrals", () => {
  const result = inspectSearch(searchRows().reverse());
  expect(result.leak).toBe("search_downloads");
  expect(result.comparison).toMatchObject({
    downloads: 84, baselineDownloads: 84, coverage: { prior: 7, current: 7 },
    search: { prior: { impressions: 700, downloads: 50 }, current: { impressions: 567, downloads: 35 } },
  });
  expect(result.message).toContain("Search first downloads 50 → 35");
  expect(result.message).toContain("5 of 7 weekdays");
  expect(result.message).toContain("at least 7 fewer");
  expect(result.message).not.toMatch(/conversion|likely|screenshots/i);
});

test("Search first downloads must fall 25% even after adding one to the latest week", () => {
  const prior = [2, 1, 1, 1, 1, 1, 1];
  expect(inspectSearch(searchRows(prior, [1, 0, 0, 1, 1, 1, 1])).leak).toBe("search_downloads");
  expect(inspectSearch(searchRows(prior, [1, 0, 1, 1, 1, 1, 1])).leak).toBe("none");
});

test("omitting any one Search pair must leave a strict loss", () => {
  const prior = [1, 1, 1, 6, 1, 1, 1];
  for (const other of [1, 2]) {
    expect(inspectSearch(searchRows(prior, [1, 1, 1, 0, 1, other, 1])).leak).toBe("none");
  }
  expect(inspectSearch(searchRows(prior, [1, 1, 1, 0, 1, 0, 1])).leak).toBe("search_downloads");
});

test("a Search watch requires two complete weeks of reconciled daily evidence", () => {
  for (const i of [0, 13]) {
    for (const invalid of [
      { downloadsProcessed: undefined }, { downloadsProcessed: addDays(through, 4) },
      { bySource: {} }, { trafficBySource: undefined }, { discoveryProcessed: addDays(through, 4) },
      { downloads: 0, downloadsProcessed: undefined, downloadsPending: true, bySource: {} },
    ]) {
      const rows = searchRows();
      rows[i] = { ...rows[i], ...invalid };
      expect(inspectSearch(rows).leak).toBe("none");
    }
  }
  const stage = { impressions: 700, pageViews: 140, downloads: 84, downloadDays: 7 };
  const week = (downloads: number) => ({ ...stage, search: { impressions: 700, downloads } });
  expect(diagnoseFunnel(week(35), week(50), through).leak).toBe("none");
});

test("the existing funnel and Search visibility alerts take priority", () => {
  for (const [expected, impressions, pageViews, downloads] of [
    ["pageView_to_install", 100, 20, 8], ["impression_to_pageView", 100, 10, 8],
    ["search_visibility", 60, 12, 8],
  ] as const) {
    const rows = searchRows(Array(7).fill(8), Array(7).fill(4));
    for (const row of rows.slice(7)) {
      Object.assign(row, { impressions, pageViews, downloads,
        bySource: { "App Store search": 4, "App referrer": downloads - 4 },
        trafficBySource: { "App Store search": { impressions, pageViews } },
      });
    }
    expect(inspectSearch(rows).leak).toBe(expected);
  }
});
