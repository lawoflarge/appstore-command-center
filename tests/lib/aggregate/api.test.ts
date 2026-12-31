import { test, expect, vi } from "vitest";
import { buildGlance, visibleAppIds } from "@/lib/aggregate/api";
import { makeStore } from "@/lib/store/store";

test("Glance removes a cached anomaly when the transfer cutoff changes", async () => {
  const values = new Map<string, unknown>();
  const store = makeStore({
    get: async <T>(path: string) => values.has(path) ? { value: values.get(path) as T, sha: "test" } : null,
    put: async () => {},
  });
  const app = { appId: "1", name: "One", hidden: false, archived: false };
  values.set("data/1/meta.json", app);
  const anomaly = { day: "2026-07-12", value: 4, baseline: 24 };
  values.set("data/insights.json", { generatedAt: "2026-07-15", apps: { "1": { anomaly } } });
  expect((await buildGlance(store, ["1"], "2026-07")).apps[0].anomaly).toEqual(anomaly);
  values.set("data/config.json", { apps: { "1": { ...app, keywords: [], countFrom: "2026-07-16" } } });
  expect((await buildGlance(store, ["1"], "2026-07")).apps[0].anomaly).toBeNull();
});

test("buildGlance assembles totals + rating + insights per visible app", async () => {
  const store = {
    readJson: async (p: string, fb: any) => {
      if (p === "data/config.json") return { apps: {} };
      if (p === "data/1/meta.json") return { appId: "1", name: "A", hidden: false, archived: false, releases: [] };
      if (p === "data/1/sales/2026-05.json") return [{ day: "2026-05-18", byCountry: {}, total: 8, redownloads: 0, proceedsUsd: 0 }];
      if (p === "data/1/ratings/2026-05.json") return [{ day: "2026-05-18", byCountry: {}, avg: 4.5, count: 100 }];
      if (p === "data/insights.json") return { generatedAt: "2026-05-18", apps: { "1": { name: "A", anomaly: null } } };
      return fb;
    },
  };
  const g = await buildGlance(store as any, ["1"], "2026-05");
  expect(g.apps[0]).toMatchObject({ appId: "1", name: "A", today: 8, rating: { avg: 4.5, count: 100 } });
  expect(g.blendedRating).toEqual({ avg: 4.5, count: 100 });
});

test("buildGlance reports each app's OWN latest-day value (with its own date), so a fresher app pulling the portfolio max ahead never N/As the lagging ones", async () => {
  // "Fresh" has analytics through 2026-06-06; "Lagging" only through 2026-06-05. The OLD design
  // pinned every app to the portfolio-wide max (06-06) and showed N/A for Lagging — which is the
  // real-world bug: one app a single day ahead turned the whole list to N/A. Each app must instead
  // report the value at ITS OWN latest day, carrying that day so the UI can label it honestly.
  const a = (day: string, downloads: number) => ({
    day, impressions: 0, pageViews: 0, downloads, sessions: 0,
    activeDevices: 0, deletions: 0, crashes: 0, bySource: {},
  });
  const store = {
    readJson: async (p: string, fb: any) => {
      if (p === "data/config.json") return { apps: {} };
      if (p === "data/1/meta.json") return { appId: "1", name: "Fresh", hidden: false, archived: false, releases: [] };
      if (p === "data/2/meta.json") return { appId: "2", name: "Lagging", hidden: false, archived: false, releases: [] };
      if (p === "data/1/analytics/2026-06.json") return [a("2026-06-05", 3), a("2026-06-06", 2)];
      if (p === "data/2/analytics/2026-06.json") return [a("2026-06-04", 1), a("2026-06-05", 4)];
      if (p === "data/insights.json") return { apps: {} };
      return fb;
    },
  };
  const g = await buildGlance(store as any, ["1", "2"], "2026-06");
  expect(g.latestDay).toBe("2026-06-06");          // portfolio-wide max — headline "data through" only
  const fresh = g.apps.find((x: any) => x.appId === "1")!;
  const lagging = g.apps.find((x: any) => x.appId === "2")!;
  expect(fresh.today).toBe(2);
  expect(fresh.latestDay).toBe("2026-06-06");
  expect(lagging.today).toBe(4);                   // its OWN latest (06-05) value, NOT N/A
  expect(lagging.latestDay).toBe("2026-06-05");
});

test("buildGlance still returns today=null only when an app has no rows at all", async () => {
  const store = {
    readJson: async (p: string, fb: any) => {
      if (p === "data/config.json") return { apps: {} };
      if (p === "data/1/meta.json") return { appId: "1", name: "Empty", hidden: false, archived: false, releases: [] };
      if (p === "data/insights.json") return { apps: {} };
      return fb; // no analytics / sales files → empty arrays
    },
  };
  const g = await buildGlance(store as any, ["1"], "2026-06");
  expect(g.apps[0].today).toBeNull();
  expect(g.apps[0].latestDay).toBe("");
});

test("buildGlance sums LIFETIME downloads across all months since firstSeen, not just the current month", async () => {
  const a = (day: string, downloads: number) => ({
    day, impressions: 0, pageViews: 0, downloads, sessions: 0,
    activeDevices: 0, deletions: 0, crashes: 0, bySource: {},
  });
  const store = {
    readJson: async (p: string, fb: any) => {
      if (p === "data/config.json") return { apps: {} };
      if (p === "data/1/meta.json") return { appId: "1", name: "A", hidden: false, archived: false, releases: [], firstSeen: "2026-05-20" };
      if (p === "data/1/analytics/2026-05.json") return [a("2026-05-25", 10), a("2026-05-26", 20)];
      if (p === "data/1/analytics/2026-06.json") return [a("2026-06-06", 3)];
      if (p === "data/insights.json") return { apps: {} };
      return fb;
    },
  };
  const g = await buildGlance(store as any, ["1"], "2026-06");
  const app = g.apps[0];
  expect(app.total).toBe(33);         // 10 + 20 (May) + 3 (June) lifetime, not just June's 3
  expect(app.today).toBe(3);          // value at the shared latest day
  expect(g.latestDay).toBe("2026-06-06");
});

test("Glance keeps sales available until the first analytics download report, including a confirmed zero", async () => {
  const pending = { day: "2026-07-14", discoveryReported: true, downloadsPending: true, downloads: 0 };
  const rows = new Map<string, unknown>([
    ["data/1/meta.json", { appId: "1", name: "One", firstSeen: "2026-07-01" }],
    ["data/1/analytics/2026-07.json", [pending]],
    ["data/1/sales/2026-07.json", [{ day: "2026-07-13", total: 4 }]],
  ]);
  const store = makeStore({
    get: async <T>(path: string) => rows.has(path) ? { value: rows.get(path) as T, sha: "test" } : null,
    put: async () => {},
  });
  expect((await buildGlance(store, ["1"], "2026-07")).apps[0])
    .toMatchObject({ latestDay: "2026-07-13", today: 4, total: 4 });
  const placeholder = { day: "2026-07-12", downloads: 0, impressions: 8 };
  rows.set("data/1/analytics/2026-07.json", [pending, placeholder]);
  expect((await buildGlance(store, ["1"], "2026-07")).apps[0])
    .toMatchObject({ latestDay: "2026-07-13", today: 4, total: 4 });
  rows.set("data/1/analytics/2026-07.json", [pending, { ...placeholder, downloadsProcessed: "2026-07-13" }]);
  expect((await buildGlance(store, ["1"], "2026-07")).apps[0])
    .toMatchObject({ latestDay: "2026-07-12", today: 0, total: 0 });
});

test("Glance skips unreported sales days but counts a confirmed zero", async () => {
  const sales = [
    { day: "2026-07-12", total: 4 }, { day: "2026-07-13", total: 0 },
    { day: "2026-07-14", total: 6 }, { day: "2026-07-15", total: 0 },
  ];
  const rows = new Map<string, unknown>([
    ["data/1/meta.json", { appId: "1", name: "One", firstSeen: "2026-07-01" }],
    ["data/1/sales/2026-07.json", sales],
  ]);
  const store = makeStore({
    get: async <T>(path: string) => rows.has(path) ? { value: rows.get(path) as T, sha: "test" } : null,
    put: async () => {},
  });
  const result = await buildGlance(store, ["1"], "2026-07");
  expect(result.latestDay).toBe("2026-07-14");
  expect(result.apps[0]).toMatchObject({ today: 6, prev: 4, deltaPct: 50, total: 10 });
  rows.set("data/1/sales/2026-07.json", [...sales.slice(0, -1), { ...sales.at(-1), reportAvailable: true }]);
  expect((await buildGlance(store, ["1"], "2026-07")).apps[0])
    .toMatchObject({ latestDay: "2026-07-15", today: 0, prev: 6, deltaPct: -100 });
});

test("keeps lagged reports and the latest rating over the first Berlin month boundary", async () => {
  const rows = new Map<string, unknown>([
    ["data/1/meta.json", { appId: "1", name: "Own", firstSeen: "2026-07-01" }],
    ["data/1/analytics/2026-06.json", [{ day: "2026-06-30", downloads: 17 }]],
    ["data/1/ratings/2026-06.json", [{ day: "2026-06-30", avg: 4.5, count: 4 }]],
    ["data/1/ratings/2026-07.json", [{ day: "2026-07-01", avg: 0, count: 0 }]],
  ]);
  const store = { readJson: async (key: string, fallback: unknown) => rows.get(key) ?? fallback };
  const glance = await buildGlance(store as any, ["1"], "2026-07");
  expect(glance.apps[0]).toMatchObject({
    total: 17, latestDay: "2026-06-30", rating: { avg: 4.5, count: 4 },
  });
  rows.set("data/config.json", { apps: { "1": { countFrom: "2026-07-01" } } });
  const transferred = await buildGlance(store as any, ["1"], "2026-07");
  expect(transferred.apps[0]).toMatchObject({ total: 0, rating: null });
});

test("visibleAppIds returns all discovered apps when config is empty (day-0 default)", async () => {
  const store = {
    readJson: async (p: string, fb: any) => {
      if (p === "data/config.json") return { apps: {} };
      if (p === "data/run-status.json") return {
        lastRun: "x", lastSuccess: "x",
        perApp: { "111": { sales: { ok: true, at: "x" } }, "222": { sales: { ok: true, at: "x" } } },
      };
      return fb;
    },
  };
  const ids = await visibleAppIds(store as any);
  expect(ids.sort()).toEqual(["111", "222"]);
});

test("visibleAppIds filters out hidden/archived apps when config has them", async () => {
  const store = {
    readJson: async (p: string, fb: any) => {
      if (p === "data/config.json") return {
        apps: {
          "111": { hidden: true, archived: false, keywords: [] },
          "222": { hidden: false, archived: true, keywords: [] },
          "333": { hidden: false, archived: false, keywords: [] },
        },
      };
      if (p === "data/run-status.json") return {
        lastRun: "x", lastSuccess: "x",
        perApp: { "111": {}, "222": {}, "333": {}, "444": {} },
      };
      return fb;
    },
  };
  const ids = await visibleAppIds(store as any);
  // 111 hidden, 222 archived → filtered. 333 explicit-visible, 444 not-in-config → default-visible.
  expect(ids.sort()).toEqual(["333", "444"]);
});

test("visibleAppIds returns [] before any cron run (no run-status yet)", async () => {
  const store = { readJson: async (_p: string, fb: any) => fb };
  expect(await visibleAppIds(store as any)).toEqual([]);
});

// App transfer: the transferred app's lifetime total, latest day and rating history start at its
// countFrom, even when its firstSeen or stored month files reach back further. Other apps keep
// their full history.
test("buildGlance logs an invalid countFrom and counts nothing for that app instead of its whole history", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const a = (day: string, downloads: number) => ({
    day, impressions: 0, pageViews: 0, downloads, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {},
  });
  const store = {
    readJson: async (p: string, fb: any) => {
      if (p === "data/config.json") return { apps: { "1": { hidden: false, archived: false, keywords: [], countFrom: "2026-11-1" } } };
      if (p === "data/1/meta.json") return { appId: "1", name: "Transferred", firstSeen: "2026-10-01", hidden: false, archived: false, releases: [] };
      if (p === "data/2/meta.json") return { appId: "2", name: "Own", firstSeen: "2026-11-01", hidden: false, archived: false, releases: [] };
      if (p === "data/1/analytics/2026-11.json") return [a("2026-11-01", 3), a("2026-11-05", 4)];
      if (p === "data/2/analytics/2026-11.json") return [a("2026-11-01", 6)];
      if (p === "data/insights.json") return { apps: {} };
      return fb;
    },
  };
  const g = await buildGlance(store as any, ["1", "2"], "2026-11");
  expect(error).toHaveBeenCalledWith(expect.stringContaining("apps.1.countFrom"));
  expect(g.apps.find((x: any) => x.appId === "1")).toMatchObject({ total: 0, today: null });
  expect(g.apps.find((x: any) => x.appId === "2")).toMatchObject({ total: 6, today: 6 });
  error.mockRestore();
});

test("buildGlance counts a countFrom app only from its cutoff and leaves other apps unchanged", async () => {
  const a = (day: string, downloads: number) => ({
    day, impressions: 0, pageViews: 0, downloads, sessions: 0,
    activeDevices: 0, deletions: 0, crashes: 0, bySource: {},
  });
  const reads: string[] = [];
  const store = {
    readJson: async (p: string, fb: any) => {
      reads.push(p);
      if (p === "data/config.json") return { apps: { "1": { hidden: false, archived: false, keywords: [], countFrom: "2026-11-01" } } };
      if (p === "data/1/meta.json") return { appId: "1", name: "Transferred", firstSeen: "2026-09-20", hidden: false, archived: false, releases: [] };
      if (p === "data/2/meta.json") return { appId: "2", name: "Own", firstSeen: "2026-10-01", hidden: false, archived: false, releases: [] };
      if (p === "data/1/analytics/2026-10.json") return [a("2026-10-30", 100), a("2026-10-31", 200)];
      if (p === "data/1/analytics/2026-11.json") return [a("2026-10-31", 200), a("2026-11-01", 3), a("2026-11-02", 4)];
      if (p === "data/2/analytics/2026-10.json") return [a("2026-10-31", 5)];
      if (p === "data/2/analytics/2026-11.json") return [a("2026-11-01", 6)];
      if (p === "data/1/ratings/2026-11.json") return [{ day: "2026-11-02", byCountry: {}, avg: 4, count: 10 }];
      if (p === "data/insights.json") return { apps: {} };
      return fb;
    },
  };
  const g = await buildGlance(store as any, ["1", "2"], "2026-11");
  const transferred = g.apps.find((x: any) => x.appId === "1")!;
  const own = g.apps.find((x: any) => x.appId === "2")!;
  expect(transferred).toMatchObject({ total: 7, today: 4, latestDay: "2026-11-02" });
  expect(own).toMatchObject({ total: 11, today: 6, latestDay: "2026-11-01" });
  // Lifetime months start at the later of firstSeen and countFrom: no read of the
  // transferred app's September or October files at all.
  expect(reads).not.toContain("data/1/analytics/2026-09.json");
  expect(reads).not.toContain("data/1/analytics/2026-10.json");
  expect(reads).toContain("data/2/analytics/2026-10.json");
});

test("Glance limits sales fallback and ratings to the snapshot date", async () => {
  const values = new Map<string, unknown>([
    ["data/1/meta.json", { appId: "1", name: "One", firstSeen: "2026-05-01" }],
    ["data/1/analytics/2026-05.json", [{ day: "2026-05-22", downloads: 0, impressions: 9 }]],
    ["data/1/sales/2026-05.json", [
      { day: "2026-05-00", total: 99 }, { day: "2026-05-21", total: 3 }, { day: "2026-05-23", total: 20 },
    ]],
    ["data/1/ratings/2026-05.json", [
      { day: "2026-05-21", avg: 4, count: 10 }, { day: "2026-05-23", avg: 5, count: 30 },
    ]],
  ]);
  const store = makeStore({
    get: async <T>(path: string) => values.has(path) ? { value: values.get(path) as T, sha: "test" } : null,
    put: async () => {},
  });
  const result = await buildGlance(store, ["1"], "2026-05", "2026-05-22");
  expect(result.latestDay).toBe("2026-05-21");
  expect(result.apps[0]).toMatchObject({ today: 3, total: 3, rating: { avg: 4, count: 10 } });
  expect(result.blendedRating).toEqual({ avg: 4, count: 10 });
});

test("Glance respects hidden and archived settings even for explicitly requested IDs", async () => {
  const gets: string[] = [];
  const values = new Map<string, unknown>([
    ["data/config.json", { apps: { "1": { hidden: true }, "2": { archived: true } } }],
    ...["1", "2", "3"].map(id => [`data/${id}/meta.json`, { appId: id, name: id, firstSeen: "2026-05-01" }] as const),
  ]);
  const store = makeStore({
    get: async <T>(path: string) => {
      gets.push(path);
      return values.has(path) ? { value: values.get(path) as T, sha: "test" } : null;
    },
    put: async () => {},
  });
  const result = await buildGlance(store, ["1", "2", "3"], "2026-05", "2026-05-22");
  expect(result.apps.map(app => app.name)).toEqual(["3"]);
  expect(gets.some(path => /^data\/[12]\//.test(path))).toBe(false);
});
