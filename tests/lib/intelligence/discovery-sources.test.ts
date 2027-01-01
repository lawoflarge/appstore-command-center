import { expect, test } from "vitest";
import { dayRange } from "@/lib/dates";
import { diagnoseFunnel, funnelWeeks } from "@/lib/intelligence/funnel";

const snapshot = "2027-01-01";
const through = "2026-12-29";

function rows() {
  return dayRange("2026-12-16", through).map(day => ({
    day, discoveryProcessed: snapshot, discoveryReported: true,
    impressions: 9, pageViews: 5, downloads: 0, downloadsPending: true,
    trafficBySource: {
      "App Store search": { impressions: 7, pageViews: 1 },
      "App Store browse": { impressions: 2, pageViews: 1 },
      "Web referrer": { impressions: 0, pageViews: 2 },
      "Unavailable": { impressions: 0, pageViews: 1 },
    },
  }));
}

function read(days: Parameters<typeof funnelWeeks>[0]) {
  const { funnelToday, funnelBaseline } = funnelWeeks(days, snapshot);
  return diagnoseFunnel(funnelToday, funnelBaseline, through);
}

test("rolls up all dated Discovery sources while Downloads are pending", () => {
  const days = rows();
  const result = read(days);
  const traffic = result.comparison?.traffic;
  const expected = {
    "App Store search": { impressions: 49, pageViews: 7 },
    "App Store browse": { impressions: 14, pageViews: 7 },
    "Web referrer": { impressions: 0, pageViews: 14 },
    "Unavailable": { impressions: 0, pageViews: 7 },
  };
  expect(traffic?.sources).toEqual({ prior: expected, current: expected });
  expect(traffic?.search).toEqual({ prior: 49, current: 49 });
  expect(result.comparison?.coverage).toEqual({ prior: 0, current: 0 });
  expect(result.leak).toBe("none");
});

test("accepts a confirmed empty day, never a partial or undated source week", () => {
  const [first, ...rest] = rows();
  const empty = { ...first, trafficBySource: undefined, pageViews: 0, impressions: 0 };
  const traffic = read([empty, ...rest]).comparison?.traffic;
  expect(traffic?.sources?.prior["Web referrer"]).toEqual({ impressions: 0, pageViews: 12 });
  expect(traffic?.sources?.current["Web referrer"]).toEqual({ impressions: 0, pageViews: 14 });
  for (const bad of [
    { ...empty, discoveryReported: false }, { ...first, discoveryProcessed: undefined },
    { ...first, discoveryProcessed: "2027-01-02" }, { ...first, trafficBySource: undefined },
    { ...first, impressions: 10 }, { ...first, pageViews: 4 },
  ]) {
    expect(read([bad, ...rest]).comparison?.traffic?.sources).toBeUndefined();
  }
  expect(read([first, ...rest, first]).comparison?.traffic?.sources).toBeUndefined();
});
