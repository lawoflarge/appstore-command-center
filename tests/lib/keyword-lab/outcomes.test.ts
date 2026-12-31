import { expect, test, vi } from "vitest";
import { makeStore } from "@/lib/store/store";
import { dayRange } from "@/lib/dates";
import { captureRelease, outcomes, type Entry } from "@/lib/keyword-lab/outcomes";
import type { RatingPoint } from "@/lib/store/paths";

const release = "2026-03-01";
const path = "data/123/keyword-lab/releases.json";
const sample: Entry = {
  version: "1.1",
  baseline: "1.0",
  release,
  status: "LIVE",
  recorded: release,
  changes: [{ locale: "en-US", before: "panels", after: "boards", reason: "Support a second query." }],
  caveats: [],
};
function fixture(entries: Entry[] = [sample], rows: unknown[] = []) {
  const data: Record<string, unknown> = {
    [path]: entries,
    "data/123/analytics/2026-02.json": rows,
    "data/123/analytics/2026-03.json": rows,
  };
  const db = makeStore({
    async get<T>(p: string) {
      return data[p] ? { value: data[p] as T, sha: "local" } : null;
    },
    async put(p, v) {
      data[p] = v;
    },
  });
  return { db, saved: () => data[path] as Entry[] };
}
function day(d: string) {
  return {
    day: d,
    downloads: 1,
    bySource: { "App Store search": 1 },
    impressions: 4,
    pageViews: 1,
    trafficBySource: { "App Store search": { impressions: 4, pageViews: 1 } },
  };
}
const week = dayRange("2026-02-22", "2026-02-28").map(day);

test("release page counts are subsets of Search firsts and require a verified split every day", async () => {
  const pages = { list: 1, product: 0, other: 0 };
  const complete = week.map((r) => ({ ...r, searchDownloadPages: pages }));
  const result = async (rows: unknown[]) => {
    const { db } = fixture([sample], rows);
    return (await outcomes(db, "123", "", "2026-04-04"))[0].windows[0];
  };
  const valid = await result(complete);
  expect(valid.before.pages).toEqual({ list: 7, product: 0, other: 0 });
  expect(valid.after.pages).toBeUndefined();
  for (const split of [
    undefined, null, [], "bad", { ...pages, list: 2 }, { ...pages, list: 2, product: -1 },
    { ...pages, list: 0.5, product: 0.5 }, { ...pages, product: "0" },
  ]) {
    const partial = await result([{ ...complete[0], searchDownloadPages: split }, ...complete.slice(1)]);
    expect(partial.before.pages).toBeUndefined();
    expect(partial.before.downloads).toBe(7);
  }
});
const point = (version: string, d = release): RatingPoint => ({
  day: d,
  byCountry: {},
  count: 0,
  avg: 0,
  release: { date: d, version },
  releaseUTC: d,
});
const live = (version: string, keywords: string) => async () => [
  {
    id: "abc",
    platform: "IOS",
    version,
    state: "READY_FOR_SALE",
    listings: [{ name: "Saw", subtitle: "", description: "", locale: "en-US", keywords }],
  },
];
test("exclude release, count complete zero days, keep partial windows unknown", async () => {
  const zero = {
    ...day("2026-03-02"),
    impressions: 0,
    pageViews: 0,
    trafficBySource: undefined,
    discoveryReported: true,
  };
  const rows = [...week, day(release), zero, ...dayRange("2026-03-03", "2026-03-08").map(day)];
  const { db } = fixture([sample], rows);
  const [r] = await outcomes(db, "123", "", "2026-03-09");
  expect(r.windows[0]).toEqual({
    days: 7,
    before: { impressions: 28, downloads: 7 },
    after: { impressions: 24, downloads: 7 },
    through: "2026-03-08",
    overlap: false,
  });
  expect(r.windows[1].after.downloads).toBeNull();
  expect((await outcomes(db, "123", "", "2026-03-08"))[0].windows[0].after.downloads).toBeNull();
  zero.discoveryReported = false;
  expect((await outcomes(db, "123", "", "2026-03-09"))[0].windows[0].after).toEqual({
    impressions: null,
    downloads: 7,
  });
});
test("duplicate dates and pending downloads cannot be used as evidence", async () => {
  const rows = [...week.slice(0, 6), { ...week[6], downloadsPending: true }];
  const { db } = fixture([sample], rows);
  expect((await outcomes(db, "123", "", "2026-04-01"))[0].windows[0].before).toEqual({
    downloads: null,
    impressions: 28,
  });
  rows.push(week[0]);
  expect((await outcomes(db, "123", "", "2026-04-01"))[0].windows[0].before.impressions).toBeNull();
});
test("only publicly matched iOS releases start a window and repeated captures are idempotent", async () => {
  const { db, saved } = fixture([{ ...sample, release: null, status: "WAITING_FOR_REVIEW" }], week);
  const collect = vi.fn(live("1.1", "boards"));
  await captureRelease(db, "123", point("1.1"), undefined, live("1.0", "panels"));
  expect((await outcomes(db, "123"))[0].windows[0].before.downloads).toBeNull();
  for (let i = 0; i < 2; i++) await captureRelease(db, "123", point("1.1"), undefined, collect);
  expect(collect).toHaveBeenCalledTimes(1);
  expect(saved()).toEqual([sample]);
});
test("a second release on the same UTC day is the baseline for the next one", async () => {
  const { db, saved } = fixture([]);
  for (const [v, d] of [
    ["1.0", release],
    ["1.1", release],
    ["1.2", "2026-03-04"],
  ])
    await captureRelease(db, "123", point(v, d), undefined, live(v, "term" + v));
  expect(saved().at(-1)?.baseline).toBe("1.1");
  expect(saved().at(-1)?.changes[0].before).toBe("term1.1");
  expect((await outcomes(db, "123", "", "2026-04-01"))[0].windows[0].overlap).toBe(true);
});
test("do not resurface earlier ownership data on transfer", async () => {
  const { db, saved } = fixture([{ ...sample, release: null, status: "WAITING_FOR_REVIEW" }]);
  await captureRelease(db, "123", point("1.1", "2026-03-11"), "2026-03-10", live("1.1", "boards"));
  expect(await outcomes(db, "123", "2026-03-10", "2026-04-01")).toEqual([]);
  expect(JSON.stringify(saved())).not.toContain("panels");
  const moved = fixture([
    sample,
    { ...sample, baseline: "1.1", version: "1.2", recorded: "2026-03-12", release: "2026-03-12" },
  ]);
  expect(await outcomes(moved.db, "123", "2026-03-10", "2026-04-01")).toEqual([]);
});

test("release windows need dated zero downloads and separately timed discovery", async () => {
  const missing = { ...day("2026-03-02"), downloads: 0, bySource: {}, searchDownloadPages: { list: 0, product: 0, other: 0 } };
  const measure = async (change: object) => {
    const rows = [
      ...week.slice(0, 6), { ...week[6], discoveryProcessed: "2026-03-10" }, day(release),
      { ...missing, ...change }, ...dayRange("2026-03-03", "2026-03-08").map(day),
    ];
    const { db } = fixture([sample], rows);
    return (await outcomes(db, "123", "", "2026-03-09"))[0].windows[0];
  };
  const w = await measure({});
  expect(w.before).toEqual({ downloads: 7, impressions: null });
  expect(w.after).toEqual({ downloads: null, impressions: 28 });
  expect((await measure({ downloadsProcessed: "2026-03-09" })).after).toEqual({ downloads: 6, impressions: 28 });
  expect((await measure({ downloadsProcessed: "2026-03-10" })).after.downloads).toBeNull();
});
