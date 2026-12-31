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
