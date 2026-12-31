import { test, expect } from "vitest";
import { mergeAnalyticsDay } from "@/lib/orchestrator";
import { reportedSearchDownloads, reportedSearchMarkets } from "@/lib/sources/analytics";

const day = (over: Record<string, unknown> = {}) => ({
  day: "2026-06-02", impressions: 0, pageViews: 0, downloads: 0,
  sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {}, ...over,
}) as any;

const counts = { impressions: 15, pageViews: 4, productViews: 3 };
const split = { list: 1, product: 1, other: 0 };
const snapshot = day({
  impressions: 15, pageViews: 4, discoveryReported: true, discoveryProcessed: "2026-06-04",
  trafficBySource: { "App Store search": { impressions: 15, pageViews: 4 } },
  downloads: 2, bySource: { "App Store search": 2 }, searchDownloadPages: split, downloadsProcessed: "2026-06-05",
});
const countries = { ...snapshot, searchDiscoveryByCountry: { US: counts }, searchDownloadsByCountry: { US: 2 } };

test("legacy rows upgrade on the same delivery, while a disputed country split stays unknown on replay", () => {
  const different = { ...snapshot, searchDiscoveryByCountry: { US: { ...counts, productViews: 2 } },
    searchDownloadsByCountry: { DE: 2 } };
  for (const [a, b] of [[countries, different], [different, countries]]) {
    expect(mergeAnalyticsDay(a, snapshot)).toMatchObject(a);
    expect(mergeAnalyticsDay(snapshot, a)).toMatchObject(a);
    const disputed = JSON.parse(JSON.stringify(mergeAnalyticsDay(a, b)));
    expect(disputed).toMatchObject({ ...snapshot, searchDiscoveryByCountry: null, searchDownloadsByCountry: null });
    for (const row of [mergeAnalyticsDay(a, disputed), mergeAnalyticsDay(disputed, b), mergeAnalyticsDay(disputed, snapshot)]) {
      expect(reportedSearchMarkets(row)).toBeUndefined();
      expect(reportedSearchDownloads(row)).toBeUndefined();
    }
    const later = { ...a, discoveryProcessed: "2026-06-06", downloadsProcessed: "2026-06-07" };
    expect(mergeAnalyticsDay(disputed, later)).toMatchObject(later);
    expect(mergeAnalyticsDay(later, disputed)).toMatchObject(later);
  }
});

test("country merges are independent across reports and from the Search download page split", () => {
  const mixed = { ...countries, searchDiscoveryByCountry: { DE: counts }, searchDownloadsByCountry: { DE: 2 },
    discoveryProcessed: "2026-06-03", downloadsProcessed: "2026-06-07" };
  for (const row of [mergeAnalyticsDay(mixed, countries), mergeAnalyticsDay(countries, mixed)]) {
    expect(reportedSearchMarkets(row)).toEqual({ US: counts });
    expect(reportedSearchDownloads(row)).toEqual({ DE: 2 });
  }
  const changed = { ...countries, searchDownloadPages: { list: 0, product: 2, other: 0 }, searchDiscoveryByCountry: { DE: counts } };
  const tied = mergeAnalyticsDay(countries, changed);
  expect(tied.searchDownloadPages).toBeUndefined();
  expect(tied.searchDiscoveryByCountry).toBeNull();
  expect(reportedSearchDownloads(tied)).toEqual({ US: 2 });
  const laterLegacy = { ...snapshot, discoveryProcessed: "2026-06-07", downloadsProcessed: "2026-06-07" };
  expect(mergeAnalyticsDay(countries, laterLegacy).searchDiscoveryByCountry).toBeUndefined();
  expect(mergeAnalyticsDay(laterLegacy, countries).searchDownloadsByCountry).toBeUndefined();
});

test("older successes after a skipped report cannot replace a newer download snapshot", () => {
  const recent = day({
    downloads: 2, bySource: { "App Store search": 2 }, searchDownloadPages: { list: 0, product: 2, other: 0 },
    downloadsProcessed: "2026-06-05",
  });
  const stale = day({
    downloads: 4, bySource: { "App Store search": 3, "Web referrer": 1 },
    searchDownloadPages: { list: 3, product: 0, other: 0 }, downloadsProcessed: "2026-06-03", impressions: 12,
  });
  for (const merged of [mergeAnalyticsDay(recent, stale), mergeAnalyticsDay(stale, recent)]) {
    expect(merged).toMatchObject({ ...recent, impressions: 12 });
  }
  const tied = { ...recent, searchDownloadPages: { list: 2, product: 0, other: 0 } };
  const unknown = mergeAnalyticsDay(recent, tied);
  expect(unknown.searchDownloadPages).toBeUndefined();
  expect(mergeAnalyticsDay(unknown, tied).searchDownloadPages).toBeUndefined();
  expect(mergeAnalyticsDay(unknown, { ...tied, downloadsProcessed: "2026-06-06" }).searchDownloadPages)
    .toEqual(tied.searchDownloadPages);
  const corrupt = { ...recent, downloadsProcessed: "9999-12-31" };
  expect(mergeAnalyticsDay(corrupt, stale)).toMatchObject(stale);
  expect(mergeAnalyticsDay(stale, corrupt)).toMatchObject(stale);
  const otherSource = { ...recent, bySource: { "App Store browse": 2 } };
  const conflict = mergeAnalyticsDay(otherSource, recent);
  expect(conflict.bySource).toEqual({});
  expect(mergeAnalyticsDay(conflict, recent).searchDownloadPages).toBeUndefined();
  const differentCount = { ...stale, downloadsProcessed: recent.downloadsProcessed };
  const waiting = mergeAnalyticsDay(recent, differentCount);
  expect(waiting.downloadsPending).toBe(true);
  expect(mergeAnalyticsDay(waiting, recent).downloadsPending).toBe(true);
  expect(mergeAnalyticsDay(waiting, stale).downloadsPending).toBe(true);
  const updates = day({ downloadsProcessed: "2026-06-11", searchDownloadPages: { list: 0, product: 0, other: 0 } });
  for (const pending of [mergeAnalyticsDay(waiting, updates), mergeAnalyticsDay(updates, waiting)]) {
    expect(pending.downloadsPending).toBe(true);
    expect(pending.searchDownloadPages).toBeUndefined();
    expect(mergeAnalyticsDay(pending, stale).downloadsPending).toBe(true);
    expect(mergeAnalyticsDay(pending, { ...recent, downloadsProcessed: "2026-06-06" }).downloads).toBe(2);
  }
  expect(mergeAnalyticsDay(waiting, { ...recent, downloadsProcessed: "2026-06-06" }).downloadsPending).toBeFalsy();
});

test("never borrows a Search split from a different positive or an unreported day", () => {
  const firsts = { downloads: 2, bySource: { "App Store search": 2 } };
  const split = { list: 2, product: 0, other: 0 };
  const prior = day({ ...firsts, searchDownloadPages: split });
  const zero = { list: 0, product: 0, other: 0 };
  const observed = day({ searchDownloadPages: zero });
  expect(mergeAnalyticsDay(prior, observed).searchDownloadPages).toEqual(split);
  expect(mergeAnalyticsDay(prior, day(firsts)).searchDownloadPages).toBeUndefined();
  expect(mergeAnalyticsDay(observed, day({ downloadsPending: true })).searchDownloadPages).toEqual(zero);
  expect(mergeAnalyticsDay(day(), observed).searchDownloadPages).toEqual(zero);
});

// The bug: Apple's rolling report drops a date to 0 ~16 days later; newest-wins then wiped the
// real count. mergeAnalyticsDay must keep the recorded positive when the re-fetch reports 0.
test("keeps a recorded positive when the re-fetched day reports 0 downloads", () => {
  const prev = day({ downloads: 35, bySource: { "App Store search": 30 } });
  const inc = day({ downloads: 0, impressions: 12 });
  const m = mergeAnalyticsDay(prev, inc);
  expect(m.downloads).toBe(35);
  expect(m.bySource).toEqual({ "App Store search": 30 });
  expect(m.impressions).toBe(12); // genuine new engagement data is still applied
});

test("a Discovery-only refresh keeps previously reported zeroes and resolves pending days", () => {
  const pending = day({ downloadsPending: true, impressions: 12 });
  const reported = day({ downloadsProcessed: "2026-06-03" });
  expect(mergeAnalyticsDay(reported, pending).downloadsPending).toBeFalsy();
  expect(mergeAnalyticsDay(pending, pending).downloadsPending).toBe(true);
  expect(mergeAnalyticsDay(pending, reported).downloadsPending).toBeFalsy();
});

test("a reported zero survives separate Discovery and download deliveries in either order", () => {
  const discovery = day({ downloadsPending: true, discoveryReported: true });
  const downloads = day({ downloads: 2 });
  for (const merged of [mergeAnalyticsDay(discovery, downloads), mergeAnalyticsDay(downloads, discovery)]) {
    expect(merged).toMatchObject({ discoveryReported: true, impressions: 0, pageViews: 0, downloads: 2 });
    expect(merged.downloadsPending).toBeFalsy();
  }
  expect(mergeAnalyticsDay(day(), downloads).discoveryReported).toBeUndefined();
});

test("honors a genuine non-zero downward revision (estimates settling)", () => {
  const prev = day({ downloads: 35 });
  const inc = day({ downloads: 30, bySource: { "App Store search": 30 } });
  const m = mergeAnalyticsDay(prev, inc);
  expect(m.downloads).toBe(30);
  expect(m.bySource).toEqual({ "App Store search": 30 });
});

test("a 0-impressions re-fetch cannot wipe recorded impressions/pageViews", () => {
  const prev = day({ impressions: 100, pageViews: 40 });
  const inc = day({ downloads: 5, impressions: 0, pageViews: 0 });
  const m = mergeAnalyticsDay(prev, inc);
  expect(m.impressions).toBe(100);
  expect(m.pageViews).toBe(40);
  expect(m.downloads).toBe(5);
});
