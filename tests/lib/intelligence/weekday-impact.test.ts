import { expect, test } from "vitest";
import { addDays } from "@/lib/dates";
import { currentInsights } from "@/lib/intelligence/current";
import { runIntelligence } from "@/lib/intelligence/engine";
import { funnelWeeks } from "@/lib/intelligence/funnel";
import { weekdayImpact } from "@/lib/intelligence/weekday-impact";

const day = "2027-01-08";
function app(appId: string, counts: (number | null)[], broken = -1) {
  const rows = counts.map((n, i) => {
    const date = addDays(day, i - 16);
    return {
      day: date, impressions: 9, pageViews: 3, downloads: n ?? 0,
      downloadsProcessed: n === null ? undefined : date,
      bySource: { [i === 0 ? "App Store browse" : "App Store search"]: i === broken ? 100 : n ?? 0 },
    };
  });
  return { appId, name: appId, releases: [], keywords: [], downloads: [], ...funnelWeeks(rows.reverse(), day) };
}

const all = [10, 0, 1, 1, 1, 1, 1, 1, 0, 2, 1, 1, 1, 2];
const some = [3, null, null, null, null, null, 2, 0, 5, null, null, null, null, 7];

test("matches weekdays across the year and checks every omission on the same pairs", async () => {
  const input = await runIntelligence({ day, apps: [app("1", all), app("2", some), app("3", [])] });
  const result = weekdayImpact(input)!;
  expect(result).toMatchObject({
    apps: 2, pairs: 9, prior: 20, current: 15, complete: { apps: 1, prior: 15, current: 8 },
    search: { prior: 7, current: 15 }, browse: { prior: 13, current: 0 },
  });
  expect(result.days).toHaveLength(7);
  expect(result.days[0]).toMatchObject({
    day: "2026-12-30", pairs: 2, prior: 13, current: 1, without: { prior: 7, current: 14 },
    browse: { prior: 13, current: 0 }, flips: true,
  });
  expect(result.days[1]).toMatchObject({ pairs: 1, prior: 0, current: 0, flips: false });
  for (const row of result.days) {
    expect(row.prior + row.without!.prior).toBe(result.prior);
    expect(row.current + row.without!.current).toBe(result.current);
  }
  expect(result.days.filter(d => d.flips)).toHaveLength(1);
});

test("respects visible apps, ownership changes, old snapshots and the reporting window", async () => {
  const input = await runIntelligence({ day, apps: [app("1", all), app("2", some), app("3", all)] });
  const visible = currentInsights(input, { apps: {
    "2": { keywords: [], archived: false, hidden: true },
    "3": { keywords: [], archived: false, hidden: false, countFrom: day },
  } });
  expect(weekdayImpact(visible)).toMatchObject({ apps: 1, pairs: 7, prior: 15, current: 8 });
  expect(weekdayImpact({ ...visible, generatedAt: addDays(day, 1) })).toBeUndefined();
  delete input.apps["1"].weekdayPairs;
  expect(weekdayImpact(input)).toBeUndefined();
});

test("missing channels suppress the split, but confirmed zeros and sparse days survive", async () => {
  const input = await runIntelligence({ day, apps: [app("1", some.slice(0, 13).concat(null), 7)] });
  const result = weekdayImpact(input)!;
  expect(result).toMatchObject({ apps: 1, pairs: 1, prior: 3, current: 0 });
  expect(result.search).toBeUndefined();
  expect(result.browse).toBeUndefined();
  expect(result.days[0].without).toBeUndefined();
  expect(result.days[0].flips).toBe(false);
  expect(result.days[1].pairs).toBe(0);
  expect(result.complete).toBeUndefined();
  expect(weekdayImpact(await runIntelligence({ day, apps: [app("2", Array(14).fill(null))] }))).toBeUndefined();
});

test("rejects duplicated, shifted, negative, inconsistent or unsafe totals", async () => {
  const input = await runIntelligence({ day, apps: [app("1", all)] });
  const rows = input.apps["1"].weekdayPairs!;
  const original = rows[0];
  for (const replacement of [rows[1], { ...original, day }, { ...original, prior: -1 }, { ...original, current: 500 }]) {
    rows[0] = replacement;
    expect(weekdayImpact(input)).toBeUndefined();
  }
  const large = [Number.MAX_SAFE_INTEGER, ...Array(13).fill(0)];
  expect(weekdayImpact(await runIntelligence({ day, apps: [app("1", large), app("2", large)] }))).toBeUndefined();
});

test("fails closed when the two coverage counts could not produce the reported overlap", async () => {
  const input = await runIntelligence({ day, apps: [app("1", some)] });
  const c = input.apps["1"].funnel.comparison!;
  for (const [prior, current] of [[0, 0], [6, 6], [7, 6], [1, 3], [2, 1], [-1, 9], [2, 2.5]]) {
    c.coverage = { prior, current };
    expect(weekdayImpact(input)).toBeUndefined();
  }
  c.coverage = { prior: 2, current: 3 };
  expect(weekdayImpact(input)?.pairs).toBe(2);
  c.downloads = 6;
  expect(weekdayImpact(input)).toBeUndefined();
});

function downloadsOnly(appId: string, values: number[], missingTraffic: number, missingDay = -1) {
  const rows = values.map((n, i) => {
    const date = addDays(day, i - 16);
    return {
      day: date, downloadsProcessed: date, downloads: n, bySource: { "App Store search": n },
      impressions: i === missingTraffic ? 0 : 20, pageViews: i === missingTraffic ? 0 : 3,
    };
  });
  return { appId, name: appId, releases: [], keywords: [], downloads: [],
    ...funnelWeeks(rows.filter((_, i) => i !== missingDay).reverse(), day) };
}

test("missing Discovery cannot reverse the portfolio download direction", async () => {
  const values = (a: number, b: number) => [...Array(7).fill(a), ...Array(7).fill(b)];
  const compare = (missing: number) => runIntelligence({
    day, apps: [downloadsOnly("1", values(1, 2), -1), downloadsOnly("2", values(5, 1), missing)],
  });
  const healthy = await compare(-1);
  const input = JSON.parse(JSON.stringify(await compare(4)));
  expect(input.apps["2"].funnel.comparison).toBeUndefined();
  expect(input.apps["2"].funnel.leak).toBe("none");
  const result = weekdayImpact(input);
  expect(result).toEqual(weekdayImpact(healthy));
  expect(result).toMatchObject({
    apps: 2, pairs: 14, prior: 42, current: 21, search: { prior: 42, current: 21 },
    complete: { apps: 2, prior: 42, current: 21 },
  });
  const visible = currentInsights(input, { apps: { "2": { keywords: [], archived: false, hidden: true } } });
  expect(weekdayImpact(visible)).toMatchObject({ apps: 1, prior: 7, current: 14 });
});

test("keeps the other six pairs across a gap, and validates the dated zero", async () => {
  const input = await runIntelligence({ day, apps: [downloadsOnly("1", all, 3, 0)] });
  expect(weekdayImpact(input)).toMatchObject({ apps: 1, pairs: 6, prior: 5, current: 7 });
  expect(weekdayImpact(input)?.complete).toBeUndefined();
  expect(weekdayImpact(input)?.days[0].pairs).toBe(0);
  expect(weekdayImpact(input)?.days[1]).toMatchObject({ pairs: 1, prior: 0, current: 0 });
  expect(weekdayImpact({ ...input, generatedAt: addDays(day, 1) })).toBeUndefined();
  input.apps["1"].weekdayPairs![2].current++;
  expect(weekdayImpact(input)).toBeUndefined();
});

test("reports the observed weekday of a new app only once, excluding unconfirmed zeros", async () => {
  const date = addDays(day, -3);
  const rows = [addDays(date, -7), date].map((d, i) => ({
    day: d, impressions: 9, pageViews: 1, downloads: 1 - i, downloadsProcessed: d,
  }));
  const analyze = async (data: Array<Omit<typeof rows[number], "downloadsProcessed"> & { downloadsProcessed?: string }>) =>
    weekdayImpact(await runIntelligence({ day, apps: [{ ...app("1", []), ...funnelWeeks(data, day) }] }));
  expect(await analyze(rows)).toMatchObject({ apps: 1, pairs: 1, prior: 1, current: 0 });
  expect(await analyze([rows[0], { ...rows[1], downloadsProcessed: undefined }])).toBeUndefined();
  expect(await analyze([rows[0], { ...rows[1], downloadsProcessed: addDays(day, 1) }])).toBeUndefined();
  expect(await analyze([...rows, rows[1]])).toBeUndefined();
  expect(await analyze([rows[1]])).toBeUndefined();
});

test("does not silently omit orphan pairs or count pre-transfer dates", async () => {
  const input = await runIntelligence({ day, apps: [app("1", all), downloadsOnly("2", all, 3)] });
  expect(weekdayImpact(input)?.apps).toBe(2);
  const second = input.apps["2"];
  second.countFrom = addDays(day, -15);
  expect(weekdayImpact(input)).toBeUndefined();
  delete second.countFrom;
  second.funnel.comparison = input.apps["1"].funnel.comparison;
  expect(weekdayImpact(input)).toBeUndefined();
  delete second.funnel.comparison;
  delete second.downloadWindow;
  expect(weekdayImpact(input)).toBeUndefined();
});
