import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { weekdayPositions } from "@/lib/keyword-lab/service";
import { configPath, keywordsPath, runStatusPath } from "@/lib/store/paths";
import { berlinDay } from "@/lib/dates";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
vi.mock("@/lib/keyword-lab/apple", () => ({}));

const id = "122";
const root = `data/${id}/keyword-lab`;
const files = new Map<string, unknown>();
const point = (term: string, checkedAt: string, rank: number | null, country = "de") => ({
  term, country, day: berlinDay(new Date(checkedAt)), checkedAt, returned: 80, rank,
});
beforeEach(() => {
  vi.useFakeTimers().setSystemTime(new Date("2026-04-04T02:00:00Z"));
  files.set(configPath(), { apps: { [id]: {} } });
  files.set(runStatusPath(), { activeAppIds: [id] });
  db.readJson.mockImplementation((p: string, fallback: unknown) => files.get(p) ?? fallback);
});
afterEach(() => {
  files.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
});

test("counts distinct visible terms but pairs only the selected weekdays in UTC", async () => {
  files.set(keywordsPath(id, "2026-03"), [
    point("CUT", "2026-03-22T23:10:00.000Z", 5),
    point("cut", "2026-03-23T09:00:00.000Z", 4), // Same Berlin day, unselected in UTC.
    point("cut", "2026-03-24T11:00:00.000Z", 6),
    point("cut", "2026-03-29T11:00:00.000Z", 2),
    point("stock", "2026-03-22T13:00:00.000Z", 9),
    point("stock", "2026-03-31T12:00:00.000Z", 1), // Opposite weekday.
    point("saw", "2026-03-29T17:00:00.000Z", 11),
    point("other", "2026-03-29T15:00:00.000Z", 8, "GB"),
  ]);
  files.set(`${root}/IOS-2026-04.json`, [
    point("cut", "2026-03-31T23:50:00.000Z", 3),
    point("cut", "2026-04-01T04:30:00.000Z", 65),
  ]);
  const report = await weekdayPositions(id, "DE", ["2026-03-29", "2026-03-31"]);
  expect(report).toMatchObject({
    earlier: 2, later: 3, matched: 1,
    unpaired: [{ term: "saw", rank: 11 }, { term: "stock", rank: 1, checkedAt: "2026-03-31T12:00:00.000Z" }],
    pairs: [
      { term: "cut", before: { rank: 5, returned: 80 }, after: { rank: 2 } },
      { term: "cut", before: { rank: 6 }, after: { rank: 3, checkedAt: "2026-03-31T23:50:00.000Z" } },
    ],
  });
  expect(db.readJson.mock.calls.some(([p]) => /MAC_OS|reviews|analytics|drafts|releases/.test(p))).toBe(false);
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("prefers recorded results and suppresses conflicting, out-of-depth and invisible ranks", async () => {
  const before = "2026-03-21T11:00:00.000Z", after = "2026-03-28T11:00:00.000Z";
  files.set(keywordsPath(id, "2026-03"), [
    point("bad", before, 81), point("empty", before, null),
    point("tie", before, 6), point("TIE", before, 8),
    point("lost", before, 7), point("lost", "2026-03-21T12:00:00.000Z", null),
    { ...point("bad day", before, 3), day: "2026-03-22" },
    point("trim", after, 4), point("part", after, 2),
  ]);
  files.set(`${root}/positions-IOS.json`, { appId: id, platform: "IOS", positions: [
    { term: "trim", country: "DE", rank: 12, returned: 25, checkedAt: before },
    { term: "trim", country: "DE", rank: 1, returned: 25, checkedAt: "2026-03-28T13:00:00.000Z" },
    { term: "tie", country: "DE", rank: 2, returned: 25, checkedAt: before },
  ] });
  expect(await weekdayPositions(id, "de", ["2026-03-28"])).toMatchObject({
    earlier: 1, later: 2, matched: 1,
    unpaired: [{ term: "part", rank: 2 }],
    pairs: [{ term: "trim", before: { source: "catalog-position", rank: 12 }, after: { source: "sample", rank: 4 } }],
  });
});

test("bounds dates before reading rank files and excludes future observations today", async () => {
  for (const dates of [
    [], ["2026-03-30", "2026-03-30"], ["2026-03-30", "2026-03-29"],
    ["2026-03-23", "2026-03-30"], ["2026-02-29"], ["2026-04-05"], ["2026-01-11"],
  ]) await expect(weekdayPositions(id, "DE", dates)).rejects.toThrow();
  await expect(weekdayPositions("../", "DE", ["2026-03-28"])).rejects.toThrow();
  await expect(weekdayPositions(id, "ZZ", ["2026-03-28"])).rejects.toThrow();
  expect(db.readJson).not.toHaveBeenCalled();
  files.set(keywordsPath(id, "2026-04"), [
    point("cut", "2026-04-04T01:00:00.000Z", 5),
    point("late", "2026-04-04T03:00:00.000Z", 7),
  ]);
  expect(await weekdayPositions(id, "DE", ["2026-04-04"])).toEqual({
    earlier: 0, later: 1, matched: 0, pairs: [],
    unpaired: [{ term: "cut", rank: 5, returned: 80, checkedAt: "2026-04-04T01:00:00.000Z", source: "sample" }],
  });
});

test("rejects unavailable apps and pretransfer UTC dates before reading rank files", async () => {
  for (const options of [{ archived: true }, { hidden: true }, { countFrom: "2026-03-22" }]) {
    files.set(configPath(), { apps: { [id]: options } });
    await expect(weekdayPositions(id, "DE", ["2026-03-28"])).rejects.toThrow();
  }
  await expect(weekdayPositions("123", "DE", ["2026-03-28"])).rejects.toThrow();
  expect(db.readJson.mock.calls.every(([p]) => p === configPath() || p === runStatusPath())).toBe(true);
});

test("the 90-day boundary follows Berlin, even when today's Apple date has not advanced", async () => {
  const dates = ["2026-01-12", "2026-01-18"];
  files.set(configPath(), { apps: { [id]: { countFrom: "2026-01-05" } } });
  files.set(keywordsPath(id, "2026-01"), [
    point("wood", "2026-01-05T00:00:00.000Z", 5),
    point("wood", "2026-01-12T00:00:00.000Z", 7),
    point("saw", "2026-01-05T17:00:00.000Z", 8),
    point("saw", "2026-01-12T11:00:00.000Z", 10),
  ]);
  const report = await weekdayPositions(id, "DE", dates);
  expect(report.pairs.map((r) => r.term)).toEqual(["saw", "wood"]);
  vi.setSystemTime(new Date("2026-04-04T22:01:00Z"));
  await expect(weekdayPositions(id, "DE", dates)).rejects.toThrow();
  await expect(weekdayPositions(id, "DE", ["2026-04-05"])).rejects.toThrow();
});
