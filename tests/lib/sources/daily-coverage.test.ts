import { expect, test } from "vitest";
import { addDays } from "@/lib/dates";
import { funnelWeeks, hasFunnelCoverage } from "@/lib/intelligence/funnel";
import { mergeAnalyticsDay } from "@/lib/orchestrator";
import { parseAnalyticsGroups } from "@/lib/sources/analytics";

const day = "2026-06-02";
const traffic = {
  report: "App Store Discovery and Engagement Standard", processingDate: "2026-06-04",
  segments: ["Date,App Apple Identifier,Event,Counts\n2026-06-02,123,Page view,5"],
};
const downloads = (rows: string, processingDate = "2026-06-04") => ({
  report: "App Downloads Standard", processingDate,
  segments: ["Date,App Apple Identifier,Download Type,Counts\n" + rows],
});

test("a later Downloads date does not cover a gap in earlier traffic", () => {
  const valid = downloads("2026-06-03,123,First-time download,1");
  const days = parseAnalyticsGroups([traffic, valid], "123");
  expect(days[day]).toMatchObject({ pageViews: 5, downloadsPending: true });
  expect(days[day].downloadsProcessed).toBeUndefined();
  expect(days["2026-06-03"].downloads).toBe(1);
});

test("neither refresh order can turn a missing delivery into a confirmed zero", () => {
  const pending = parseAnalyticsGroups([traffic])[day];
  const legacy = { ...pending, downloadsPending: undefined };
  const zero = parseAnalyticsGroups([downloads("2026-06-02,123,Auto-update,1")])[day];
  for (const gap of [mergeAnalyticsDay(legacy, pending), mergeAnalyticsDay(pending, legacy)]) {
    expect(gap.downloadsPending).toBe(true);
    for (const refreshed of [mergeAnalyticsDay(gap, zero), mergeAnalyticsDay(zero, gap)]) {
      expect(refreshed.downloadsPending).toBeFalsy();
      expect(refreshed.downloadsProcessed).toBe("2026-06-04");
      expect(refreshed.pageViews).toBe(5);
    }
  }
});

test.each([
  "2026-06-02,123,First-time downloa,7",
  "2026-06-02,999,First-time download,7",
])("an incomplete or foreign download row cannot replace the last valid day (%s)", (bad) => {
  const prior = downloads("2026-06-02,123,First-time download,9", "2026-06-03");
  const newer = downloads("2026-06-02,123,First-time download,2\n" + bad);
  const days = parseAnalyticsGroups([traffic, prior, newer], "123");
  expect(days[day]).toMatchObject({ pageViews: 5, downloads: 9, downloadsProcessed: "2026-06-03" });
  expect(parseAnalyticsGroups([traffic, newer], "123")[day].downloadsPending).toBe(true);
});

test("an unidentifiable or foreign report does not count toward another app", () => {
  const anonymous = { ...traffic, segments: ["Date,Event,Counts\n2026-06-02,Page view,5"] };
  const foreign = { ...traffic, segments: [traffic.segments[0].replace(",123,", ",321,")] };
  for (const group of [anonymous, foreign]) {
    expect(() => parseAnalyticsGroups([group], "123")).toThrow("No valid daily analytics deliveries");
    expect(parseAnalyticsGroups([group, traffic], "123")[day].pageViews).toBe(5);
  }
  expect(parseAnalyticsGroups([], "123")).toEqual({});
  const header = "Date,App Apple Identifier,Download Type,Counts";
  expect(parseAnalyticsGroups([{ ...downloads(""), segments: [header] }], "123")).toEqual({});
});

test("a partial traffic week survives a missing download date, but a disputed count blocks it", () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({
    day: addDays(day, -i), impressions: 12, pageViews: 2, downloads: 1, downloadsProcessed: day,
  }));
  const partial = { ...rows[0], downloads: 0, downloadsPending: true, downloadsProcessed: undefined };
  expect(hasFunnelCoverage(partial)).toBe(false);
  const date = addDays(day, 3);
  const read = (gap: typeof partial | typeof rows[number]) => funnelWeeks([gap, ...rows.slice(1)], date);
  expect(read(partial).funnelToday).toMatchObject({
    impressions: 84, downloads: 6, downloadDays: 6, matched: { days: 6, prior: 6, current: 6 },
  });
  const disputed = { ...partial, downloadsProcessed: day };
  expect(read(disputed).funnelToday).toBeNull();
});
