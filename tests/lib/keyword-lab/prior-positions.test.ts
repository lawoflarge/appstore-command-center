import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { priorPositions } from "@/lib/keyword-lab/prior-positions";
import { run } from "@/lib/keyword-lab/service";
import { configPath, keywordsPath, runStatusPath } from "@/lib/store/paths";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
vi.mock("@/lib/keyword-lab/apple", () => ({
  metadata: async () => [],
  lookup: async () => ({ name: "External", version: {} }),
}));

const current = {
  term: "Panel cuts", country: "GB", rank: 6, returned: 72,
  day: "2026-03-30", checkedAt: "2026-03-30T12:15:00.000Z", top: [],
};
const point = {
  country: "gb", term: "Ｐanel   cuts", rank: 9, returned: 50, checkedAt: "2026-03-29T22:15:00.000Z",
};
const earlier = { ...point, checkedAt: "2026-03-28T23:15:00.000Z" };
const series = (positions: unknown[]) => ({ appId: "42", platform: "IOS", positions });
const positionPath = "data/42/keyword-lab/positions-IOS.json";
const files = new Map<string, unknown>();
const workspace = () => run("workspace", { appId: "42", country: "GB" });
const readEarlier = (rows: unknown[]) => priorPositions(series(rows), "42", [current], new Map(), "2026-03-01");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date("2026-03-30T14:00:00Z") });
  files.clear();
  files.set(configPath(), { apps: { "42": {}, "43": { archived: true } } });
  files.set(runStatusPath(), { activeAppIds: ["42", "43"] });
  files.set(positionPath, series([earlier, point]));
  files.set("data/42/keyword-lab/IOS-2026-03.json", [current]);
  db.readJson.mockImplementation((p: string, fallback: unknown) => files.get(p) ?? fallback);
});
afterEach(() => { vi.useRealTimers(); });

test("earlier positions enrich history without changing the latest sample, watches or the scheduled files", async () => {
  const w = await workspace();
  expect(w.history).toHaveLength(2);
  expect(w.history).toContainEqual({ ...earlier, country: "GB", day: "2026-03-29", source: "catalog-position" });
  expect(w.history).toContainEqual({
    term: current.term, country: "GB", day: current.day, returned: 72, rank: 6, checkedAt: current.checkedAt,
  });
  expect(w.samples).toEqual([current]);
  expect(w.watches).toEqual([]);
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("Berlin days honor the spring and fall clock changes", () => {
  const instants = ["2026-03-28T22:59:59.999Z", "2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z",
    "2026-10-24T22:00:00.000Z", "2026-10-25T22:59:59.999Z", "2026-10-25T23:00:00.000Z"];
  const days = instants.map((checkedAt) => priorPositions(series([{ ...point, checkedAt }]), "42",
    [{ ...current, day: "2026-10-27", checkedAt: "2026-10-27T15:00:00.000Z" }], new Map(), "2026-03-01")[0].day);
  expect(days).toEqual(["2026-03-28", "2026-03-29", "2026-03-30", "2026-10-25", "2026-10-25", "2026-10-26"]);
});

test("an existing scheduled point wins over an import for the same normalized term, store and day", async () => {
  const scheduled = { day: "2026-03-29", term: "Panel cuts", country: "GB", rank: 7 };
  files.set(keywordsPath("42", scheduled.day), [scheduled]);
  const { history } = await workspace();
  expect(history).toContainEqual(scheduled);
  expect(history).toHaveLength(2);
  expect(history.every((p) => !p.source)).toBe(true);
});

test("use the most recent instant only, reject conflicts at that instant regardless of input order", () => {
  const later = { ...earlier, checkedAt: "2026-03-29T21:59:59.000Z", rank: 11 };
  for (const rows of [[earlier, later], [later, earlier]]) {
    expect(readEarlier([...rows, later])).toMatchObject([{ rank: 11 }]);
    expect(readEarlier([...rows, { ...earlier, rank: null }])).toMatchObject([{ rank: 11 }]);
    expect(readEarlier([...rows, { ...later, returned: 25 }])).toEqual([]);
    expect(readEarlier([...rows, { ...later, rank: 12 }])).toEqual([]);
  }
});

test("empty, short and missed samples retain their actual result depths", () => {
  for (const returned of [0, 3, 199]) {
    expect(readEarlier([{ ...earlier, returned, rank: null }])).toMatchObject([{ returned, rank: null }]);
  }
});

test("unpaired terms, other markets and observations on or after the latest full date are absent", () => {
  expect(readEarlier([point, { ...earlier, term: "other" }, { ...earlier, country: "US" },
    { ...earlier, checkedAt: "2026-03-31T02:10:00.000Z" }])).toEqual([]);
});

test("malformed position data cannot replace a full sample or add a competitor list", async () => {
  for (const bad of [null, [], { ...series([earlier]), appId: "43" }, { ...series([earlier]), platform: "MAC_OS" },
    ...[{ returned: 3 }, { rank: 0 }, { returned: 201 }, { checkedAt: "2026-02-31T10:00:00.000Z" },
      { checkedAt: "bad" }, { term: "" }, { country: "ZZ" }, { top: [] }].map((props) => series([{ ...earlier, ...props }]))]) {
    files.set(positionPath, bad);
    const w = await workspace();
    expect(w.samples).toEqual([current]);
    expect(w.history).toHaveLength(1);
  }
});

test("imported points follow the same 90-day window and inclusive app cutoff", async () => {
  files.set(positionPath, series([earlier, { ...point, checkedAt: "2025-12-30T12:00:00.000Z" }]));
  expect((await workspace()).history).toHaveLength(2);
  files.set(configPath(), { apps: { "42": { countFrom: "2026-03-29" } } });
  expect((await workspace()).history).toHaveLength(2);
  files.set(configPath(), { apps: { "42": { countFrom: "2026-03-30" } } });
  expect((await workspace()).history).toHaveLength(1);
});

test("a broken optional JSON file cannot hide the workspace or suppress other store failures", async () => {
  for (const problem of [new SyntaxError("malformed position file"), new Error("Store unavailable")]) {
    db.readJson.mockImplementation(async (p: string, fallback: unknown) => {
      if (p === positionPath) throw problem;
      return files.get(p) ?? fallback;
    });
    if (problem instanceof SyntaxError) {
      const w = await workspace();
      expect(w.history).toHaveLength(1);
      expect(w.samples).toEqual([current]);
    } else {
      await expect(workspace()).rejects.toThrow("Store unavailable");
    }
  }
});

test("Mac, archived and external requests never access the iOS history partition", async () => {
  await run("workspace", { appId: "42", platform: "MAC_OS", country: "GB" });
  await expect(run("workspace", { appId: "43", scope: "portfolio", country: "GB" })).rejects.toThrow("App unavailable");
  await run("workspace", { appId: "44", country: "GB" });
  expect(db.readJson.mock.calls.every(([p]) => !p.includes("positions-IOS"))).toBe(true);
});
