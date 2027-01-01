import { beforeEach, expect, test, vi } from "vitest";
import { run } from "@/lib/keyword-lab/service";
import { actions } from "@/lib/keyword-lab/contract";
import { storefrontChanges } from "@/lib/keyword-lab/storefront-changes";
import { configPath, insightsPath, runStatusPath } from "@/lib/store/paths";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
const files = new Map<string, unknown>();
const through = "2026-03-19";
function app(before: number, after: number, country = "ES", full = true) {
  const values = [before, after];
  const row = { country, impressions: values, views: [1, 0], downloads: full ? values : undefined };
  return { searchMarkets: { through, downloadsComplete: full, rows: [row] } };
}
const set = (apps: Record<string, unknown>) => {
  files.set(runStatusPath(), { activeAppIds: Object.keys(apps) });
  files.set(insightsPath(), { generatedAt: "2026-03-22", apps });
};
const read = () => run("storefrontContext", {});
beforeEach(() => {
  vi.clearAllMocks();
  files.clear();
  files.set(configPath(), { apps: {} });
  db.readJson.mockImplementation(async (path: string, fallback: unknown) => files.get(path) ?? fallback);
});

test("excludes the chosen app and checks whether the other apps still rose without their strongest gainer", async () => {
  set({ 1: app(11, 4), 2: app(1, 5), 3: app(2, 5), 4: app(7, 8), 5: app(1, 1), 6: app(55, 1, "US"), 7: app(0, 77, "ES", false) });
  const result = await read();
  const report = storefrontChanges(result, "downloads");
  expect(report.covered).toBe(6);
  expect(report.rows[0]).toMatchObject({ appId: "6", otherApps: 0, others: null, withoutLargest: null, opposite: false });
  expect(report.rows[1]).toMatchObject({
    appId: "1", country: "ES", downloads: [11, 4], change: -7, otherApps: 4, rose: 3, fell: 0,
    others: [11, 19], withoutLargest: 4, opposite: true,
  });
  const all = storefrontChanges(result, "impressions");
  expect(all.covered).toBe(7);
  expect(all.rows.find(r => r.appId === "1")).toMatchObject({ others: [11, 96], withoutLargest: 8 });
  expect(db.readJson).toHaveBeenCalledTimes(3);
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("a single large mover, a tie and unavailable peers cannot explain a broader shift", async () => {
  set({ 1: app(5, 1), 2: app(1, 12), 3: app(9, 2), 4: app(0, 0) });
  const report = storefrontChanges(await read(), "downloads");
  expect(report.rows.find(r => r.appId === "1")).toMatchObject({ others: [10, 14], withoutLargest: -7, opposite: false });
  expect(report.rows.find(r => r.appId === "2")).toMatchObject({ others: [14, 3], withoutLargest: -4, opposite: true });
  expect(report.rows.some(r => r.appId === "4")).toBe(false);
  set({ 1: app(5, 1), 2: app(1, 9), 3: app(9, 1) });
  expect(storefrontChanges(await read(), "downloads").rows.find(r => r.appId === "1"))
    .toMatchObject({ others: [10, 10], opposite: false });
  set({ 1: app(5, 1), 2: app(1, 4) });
  expect(storefrontChanges(await read(), "downloads").rows[0]).toMatchObject({ otherApps: 1, withoutLargest: null, opposite: false });
});

test("only visible apps with the same full dates, valid country data and the same owner contribute", async () => {
  const duplicate = app(4, 444);
  duplicate.searchMarkets.rows.push(duplicate.searchMarkets.rows[0]);
  const stale = app(1, 555);
  stale.searchMarkets.through = "2026-03-18";
  set({
    1: app(3, 1), 2: app(1, 222), 3: app(1, 333), 4: duplicate, 5: stale,
    6: { ...app(1, 666), countFrom: "2026-03-07" }, 7: app(1, 777),
    8: { ...app(1, 8), countFrom: "2026-03-06" }, 9: app(1, 999, "bad"),
  });
  files.set(configPath(), { apps: { 2: { hidden: true }, 3: { archived: true },
    6: { countFrom: "2026-03-07" }, 7: { countFrom: "2026-03-01" }, 8: { countFrom: "2026-03-06" } } });
  const result = await read();
  expect(result.visibleIds).toEqual(["1", "4", "5", "6", "7", "8", "9"]);
  expect(result.groups.map(g => g.appId)).toEqual(["1", "8"]);
  expect(storefrontChanges(result, "views").rows[0].others).toEqual([1, 0]);
  expect(actions.storefrontContext.safeParse({ showHidden: true }).success).toBe(false);
});

test("refuses to infer a zero from missing reports and keeps partial app weeks out of the cohort", async () => {
  const partial = app(2, 8, "ES", false);
  set({ 1: { searchMarkets: { ...partial.searchMarkets, paired: { dates: ["2026-03-19"], rows: [app(5, 3).searchMarkets.rows[0]] } } } });
  const report = await read();
  expect(storefrontChanges(report, "downloads")).toEqual({ covered: 0, coveredIds: [], rows: [] });
  expect(storefrontChanges(report, "views").coveredIds).toEqual(["1"]);
  expect(storefrontChanges(report, "impressions").rows).toHaveLength(1);
  files.delete(insightsPath());
  await expect(read()).rejects.toThrow();
  files.set(insightsPath(), { generatedAt: "2999-03-22", apps: {} });
  await expect(read()).rejects.toThrow();
});
