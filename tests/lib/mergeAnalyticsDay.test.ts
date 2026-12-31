import { test, expect } from "vitest";
import { mergeAnalyticsDay } from "@/lib/orchestrator";

const day = (over: Record<string, unknown> = {}) => ({
  day: "2026-06-02", impressions: 0, pageViews: 0, downloads: 0,
  sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {}, ...over,
}) as any;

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
