import { beforeEach, expect, test, vi } from "vitest";
import { run } from "@/lib/keyword-lab/service";
import { configPath, runStatusPath } from "@/lib/store/paths";
import { addDays } from "@/lib/dates";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));

const input = { appId: "42" };
const file = "data/keyword-lab/google-search.json";
const files = new Map<string, unknown>();
const counts = (impressions: number, clicks = 0) => ({ clicks, impressions });
const series = (from: string, a: number[]) =>
  Array.from({ length: 28 }, (_, i) => ({ day: addDays(from, i), ...counts(a[i] ?? 0) }));
const web = (impressions: number) => ({ ...counts(impressions), position: 5.2 });
const url = "/en/apps/one";
function period(from: string) {
  return {
    web: series(from, [20, 10, 5, 1]),
    ai: series(from, [1]),
    pages: [
      { appId: "42", path: url, web: web(7), ai: null,
        detail: { path: url, dates: series(from, [1, 3, 3]), queries: [{ term: "is one free", ...web(4) }] } },
      { appId: "43", path: "/en/apps/two", web: web(30), ai: null,
        detail: { path: "/en/apps/two", dates: series(from, [20, 10]), queries: [{ term: "other app", ...web(30) }] } },
    ],
  };
}
const build = () => ({
  property: "lawoflarge.app", exportedAt: "2026-03-04T08:30:00.000Z",
  previous: period("2026-01-05"), current: period("2026-02-02"),
});
beforeEach(() => {
  vi.clearAllMocks();
  files.clear();
  files.set(configPath(), { apps: { 42: {}, 43: {} } });
  files.set(runStatusPath(), { activeAppIds: ["42", "43"] });
  files.set(file, build());
  db.readJson.mockImplementation(async (key, fallback) => files.get(key) ?? fallback);
});

test("uses property days, not the sum of page rows, and returns only the selected app", async () => {
  const x = build();
  x.current.web = series("2026-02-02", [2, 1, 20, 20]);
  x.current.ai = series("2026-02-02", [1, 1]);
  x.current.pages[0].detail.dates = series("2026-02-02", [1, 0, 3, 3]);
  x.current.pages[1].detail.dates = series("2026-02-02", [0, 0, 15, 15]);
  x.current.pages[0].detail.queries = [{ term: "free photo check", ...web(5) }];
  files.set(file, x);
  const a = await run("googleSearch", input, true);
  expect(a).toMatchObject({
    appId: "42", timeZone: "America/Los_Angeles",
    current: { from: "2026-02-02", through: "2026-03-01", web: counts(43), ai: counts(2) },
    previous: { web: counts(36), ai: counts(1) },
    sensitivity: { from: "2026-01-05", through: "2026-01-06", matchedFrom: "2026-02-02", matchedThrough: "2026-02-03",
      previousRemoved: 30, currentRemoved: 3, previousRemaining: 6, currentRemaining: 40 },
  });
  expect(a?.current.pages).toHaveLength(1);
  expect(a?.current.pages[0]).toMatchObject({ path: url, ai: null, queries: [{ term: "free photo check" }] });
  expect(JSON.stringify(a)).not.toMatch(/other app|\/two|2026-02-09/);
  expect(db.writeJson).not.toHaveBeenCalled();
  expect(new Set(db.readJson.mock.calls.map(([p]) => p))).toEqual(new Set([configPath(), runStatusPath(), file]));
});

test("keeps a missing query export, a missing page, missing AI and observed zero distinct", async () => {
  const x = build();
  files.set(file, { ...x, current: { ...x.current, ai: null, pages: [{ appId: "42", path: url, web: web(9), ai: null, detail: null }] },
    previous: { ...x.previous, pages: [], ai: series("2026-01-05", []) } });
  const a = await run("googleSearch", input);
  expect(a?.current.ai).toBeNull();
  expect(a?.current.pages[0].queries).toBeNull();
  expect(a?.previous?.pages).toEqual([]);
  expect(a?.previous?.ai).toEqual(counts(0));
  files.delete(file);
  expect(await run("googleSearch", input)).toBeNull();
});

test("drops the entire prior period when it straddles the app transfer date", async () => {
  files.set(configPath(), { apps: { 42: { countFrom: "2026-02-02" } } });
  const a = await run("googleSearch", input);
  expect(a?.previous).toBeNull();
  expect(a?.sensitivity).toBeNull();
  expect(a?.current.web.impressions).toBe(36);
  files.set(configPath(), { apps: { 42: { countFrom: "2026-02-03" } } });
  expect(await run("googleSearch", input)).toBeNull();
});

test("denies hidden, archived and external apps before loading private evidence", async () => {
  for (const settings of [{ hidden: true }, { archived: true }]) {
    files.set(configPath(), { apps: { 42: settings } });
    await expect(run("googleSearch", input)).rejects.toThrow();
  }
  await expect(run("googleSearch", { appId: "57" })).rejects.toThrow();
  expect(db.readJson.mock.calls.some(([p]) => p === file)).toBe(false);
});

test("keeps a zero first window and the first of tied date pairs separate", async () => {
  const x = build();
  const prior = { ...x.previous, web: series("2026-01-05", []), ai: null, pages: [] };
  files.set(file, { ...x, previous: prior });
  expect((await run("googleSearch", input))?.sensitivity).toBeNull();
  files.set(file, { ...x, previous: { ...prior, web: series("2026-01-05", [10, 5, 10]) } });
  expect((await run("googleSearch", input))?.sensitivity).toMatchObject({ from: "2026-01-05", previousRemaining: 10 });
});

test("never exposes a missing page as a measured zero or as another app’s page", async () => {
  files.set(runStatusPath(), { activeAppIds: ["42", "43", "44"] });
  const result = await run("googleSearch", { appId: "44" });
  expect(result?.current.pages).toEqual([]);
  expect(result?.previous?.pages).toEqual([]);
  expect(result?.current.web.impressions).toBe(36);
});

test("prioritizes the busiest disclosed phrase with zero clicks and an average Web position of ten or better", async () => {
  const x = build();
  x.current.pages[1].detail.queries = [{ term: "two", ...web(10) }, { term: "two free", ...web(19) }];
  files.set(file, x);
  expect((await run("googleSearch", { appId: "43" }))?.candidate).toMatchObject({ term: "two free", impressions: 19, path: "/en/apps/two" });
  expect((await run("googleSearch", input))?.candidate).toBeNull();
  x.current.pages[1].detail.queries[0].position = 10.1;
  x.current.pages[1].detail.queries[1].impressions = 9;
  expect((await run("googleSearch", { appId: "43" }))?.candidate).toBeNull();
});

test("rejects page activity when the source reports zero, without summing URLs", async () => {
  const x = build();
  const ordinary = { appId: "42", path: url, web: web(7), ai: null, detail: null };
  const broken = [
    { ...x.current, web: series("2026-02-02", []), ai: null, pages: [ordinary] },
    { ...x.current, ai: series("2026-02-02", []), pages: [{ ...ordinary, ai: counts(1) }] },
    { ...x.current, pages: [{ ...ordinary, web: { ...web(7), clicks: 1 } }] },
  ];
  for (const current of broken) {
    files.set(file, { ...x, current });
    await expect(run("googleSearch", input)).rejects.toThrow("Invalid search evidence");
  }
  files.set(file, x);
  expect((await run("googleSearch", input))?.current.web.impressions).toBe(36);
});

test("uses a consecutive stretch even when the busiest individual dates are separated", async () => {
  const x = build();
  files.set(file, { ...x, previous: { web: series("2026-01-05", [100, 1, 90, 2]), ai: null, pages: [] } });
  expect((await run("googleSearch", input))?.sensitivity).toMatchObject({
    previousRemoved: 101, previousRemaining: 92, currentRemoved: 30,
  });
});

test("rejects malformed, crossed, overlapping or unsafe exports", async () => {
  for (const damage of [
    (s: ReturnType<typeof build>) => s.previous.web.pop(),
    (s: ReturnType<typeof build>) => { s.current.web = []; },
    (s: ReturnType<typeof build>) => { s.previous.web[27].day = "invalid"; },
    (s: ReturnType<typeof build>) => { s.current.web[1].day = "2026-02-31"; },
    (s: ReturnType<typeof build>) => { s.current.ai.push(s.current.ai[1]); },
    (s: ReturnType<typeof build>) => { s.exportedAt = "invalid"; },
    (s: ReturnType<typeof build>) => { s.previous = s.current; },
    (s: ReturnType<typeof build>) => { s.current.web[1].day = s.current.web[0].day; },
    (s: ReturnType<typeof build>) => { s.current.ai[1].day = "2026-02-04"; },
    (s: ReturnType<typeof build>) => { s.current.ai[1].impressions = 100; },
    (s: ReturnType<typeof build>) => { s.current.pages[0].path = "/t/one"; },
    (s: ReturnType<typeof build>) => { s.current.pages[1].detail.path = url; },
    (s: ReturnType<typeof build>) => { s.current.pages[0].detail.dates[1].clicks = 1; },
    (s: ReturnType<typeof build>) => { s.current.pages[0].detail.queries[0].term = "unsafe\nrow"; },
    (s: ReturnType<typeof build>) => { s.current.pages[0].detail.queries[0].impressions = 99; },
    (s: ReturnType<typeof build>) => { s.current.pages[0].appId = "43"; },
    (s: ReturnType<typeof build>) => { s.current.pages.push(s.current.pages[1]); },
    (s: ReturnType<typeof build>) => { s.exportedAt = "2026-03-01T04:00:00.000Z"; },
    (s: ReturnType<typeof build>) => { s.exportedAt = "2099-01-01T04:00:00.000Z"; },
  ]) {
    const s = build();
    damage(s);
    files.set(file, s);
    await expect(run("googleSearch", input)).rejects.toThrow("Invalid search evidence");
  }
});
