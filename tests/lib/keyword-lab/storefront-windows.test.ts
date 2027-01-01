import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { actions } from "@/lib/keyword-lab/contract";
import { run } from "@/lib/keyword-lab/service";
import { addDays } from "@/lib/dates";
import { analyticsPath, configPath, runStatusPath, type AnalyticsDay } from "@/lib/store/paths";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
const input = { appId: "42", country: "ES", through: "2026-01-01" };
const files = new Map<string, unknown>();
const read = () => run("storefrontWindows", input);
const path = (month: string) => analyticsPath("42", month);
const rows = (month: string) => files.get(path(month)) as AnalyticsDay[];

function daily(day: string, n: number, country = "ES") {
  const part = { list: n, product: 0, other: 0 };
  return {
    day, impressions: 9, pageViews: 3, downloads: n, downloadsProcessed: day, discoveryProcessed: day,
    bySource: { "App Store search": n }, searchDownloadsByCountry: { [country]: n },
    searchDownloadPages: part, searchDownloadPagesByCountry: { [country]: part },
    trafficBySource: { "App Store search": { impressions: 9, pageViews: 3 } },
    searchDiscoveryByCountry: { [country]: { impressions: 9, pageViews: 3, productViews: 1 } },
    sessions: 0, activeDevices: 0, deletions: 0, crashes: 0,
  };
}

beforeEach(() => {
  vi.useFakeTimers().setSystemTime(new Date("2026-01-04T10:00:00Z"));
  files.clear();
  vi.clearAllMocks();
  files.set(configPath(), { apps: {} });
  files.set(runStatusPath(), { activeAppIds: ["42"] });
  const series = Array.from({ length: 18 }, (_, i) => daily(addDays(input.through, i - 15), i < 9 ? 2 : 1));
  files.set(path("2025-12"), series.slice(0, 15));
  files.set(path("2026-01"), series.slice(15));
  db.readJson.mockImplementation(async (file: string, fallback: unknown) => files.get(file) ?? fallback);
});
afterEach(() => { vi.useRealTimers(); });

test("compares five consecutive endings across New Year's Day and removes matched pairs", async () => {
  rows("2026-01").push(daily("2025-12-31", 999));
  const result = await read();
  expect(result.windows.map(w => w.through)).toEqual(["2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03"]);
  expect(result.windows.map(w => w.downloads?.change)).toEqual([-5, -6, -7, -6, -5]);
  expect(result.windows[2]).toMatchObject({
    downloads: { counts: [14, 7], change: -7, withoutPair: [-6, -6], held: true },
    views: { counts: [7, 7], change: 0, held: false }, impressions: { counts: [63, 63] },
    pages: { list: [14, 7], product: [0, 0], other: [0, 0] },
  });
  expect(db.readJson).toHaveBeenCalledTimes(4);
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("a single weekday can account for the difference and zero is allowed on a reconciled day", async () => {
  const dec = rows("2025-12");
  for (let i = 0; i < 9; i++) dec[i] = daily(dec[i].day, 1);
  rows("2026-01")[0] = daily(input.through, 3, "GB");
  expect((await read()).windows[2].downloads).toEqual({ counts: [7, 6], change: -1, withoutPair: [-1, 0], held: false });
});

test("requires complete dated partitions independently and refuses duplicate, disputed and future rows", async () => {
  const jan = rows("2026-01");
  jan[0].searchDownloadPagesByCountry = null;
  jan[0].discoveryProcessed = "2026-01-05";
  jan[1].downloadsPending = true;
  let result = await read();
  expect(result.windows[2]).toMatchObject({ impressions: null, views: null, downloads: { change: -7 }, pages: null });
  expect(result.windows[3].downloads).toBeNull();
  delete jan[0].downloadsProcessed;
  jan[0].discoveryProcessed = input.through;
  result = await read();
  expect(result.windows[2]).toMatchObject({ downloads: null, views: { change: 0 } });
  expect(result.windows[1].downloads?.change).toBe(-6);
  jan.push(jan[0]);
  expect((await read()).windows[2].views).toBeNull();
  rows("2025-12")[14].searchDownloadsByCountry = { ES: 555 };
  expect((await read()).windows[1].downloads).toBeNull();
});

test("filters pre-transfer days and never exposes the current UTC event date", async () => {
  files.set(configPath(), { apps: { 42: { countFrom: "2025-12-19" } } });
  vi.setSystemTime(new Date("2026-01-02T23:15:00Z"));
  const result = await read();
  expect(result.windows.map(w => w.downloads?.change)).toEqual([undefined, undefined, -7]);
  expect(result.windows.at(-1)?.through).toBe("2026-01-01");
});

test("rejects unavailable apps, invalid days and unbounded history before any analytics read", async () => {
  const schema = actions.storefrontWindows;
  for (const bad of [{ country: "XX" }, { through: "2026-02-29" }, { appId: "../42" }, { showHidden: true }])
    expect(schema.safeParse({ ...input, ...bad }).success).toBe(false);
  for (const through of ["2026-01-04", "2025-01-01"])
    await expect(run("storefrontWindows", { ...input, through })).rejects.toThrow();
  for (const cfg of [{ hidden: true }, { archived: true }, { countFrom: "invalid" }]) {
    files.set(configPath(), { apps: { 42: cfg } });
    await expect(read()).rejects.toThrow();
  }
  files.set(runStatusPath(), { activeAppIds: [] });
  await expect(read()).rejects.toThrow();
  expect(db.readJson.mock.calls.every(([p]) => [configPath(), runStatusPath()].includes(p))).toBe(true);
});
