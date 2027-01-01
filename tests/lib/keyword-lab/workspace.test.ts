import { expect, test, vi } from "vitest";
import { addDays, berlinDay } from "@/lib/dates";
import { run } from "@/lib/keyword-lab/service";
import { configPath, keywordsPath, runStatusPath } from "@/lib/store/paths";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
vi.mock("@/lib/keyword-lab/apple", () => ({
  metadata: async () => [], search: async () => ({ day: "2026-12-29", rank: 6 }),
}));

test("an archive removes an app from the lab before the next discovery snapshot", async () => {
  const files = new Map<string, unknown>([
    [configPath(), { apps: {
      "41": { hidden: true, archived: true, keywords: [] },
      "42": { hidden: true, archived: false, keywords: [] },
    } }],
    [runStatusPath(), { activeAppIds: ["41", "42", "43"] }],
  ]);
  db.readJson.mockImplementation((path: string, fallback: unknown) => files.get(path) ?? fallback);
  const portfolio = await run("portfolio", {});
  expect(portfolio.map((a) => [a.id, a.hidden])).toEqual([["43", false], ["42", true]]);
  await expect(run("proposals", { appId: "41" })).rejects.toThrow("Portfolio app required");
});

test("a watch request stops if the owner archives the app before the write", async () => {
  db.readJson.mockImplementation((path: string) => path === configPath() ? { apps: {} } : { activeAppIds: ["41"] });
  db.writeJson.mockImplementationOnce(async (_path, _value, _message, merge) =>
    merge({ apps: { "41": { hidden: false, archived: true, keywords: [] } } }));
  await expect(run("watch", { appId: "41", term: "sheets", country: "US", enabled: true }, true))
    .rejects.toThrow("No current config");
});

test("a delayed public search skips the private write if the app has since been archived", async () => {
  let reads = 0;
  db.writeJson.mockClear();
  db.readJson.mockImplementation((path: string) => path === configPath()
    ? { apps: { "41": { archived: ++reads > 1, hidden: false, keywords: [] } } }
    : { activeAppIds: ["41"] });
  const sample = await run("search", { appId: "41", term: "sheets", country: "US", platform: "IOS" }, true);
  expect(sample.rank).toBe(6);
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("reloading a workspace keeps daily result counts and omits old competitor details", async () => {
  const today = berlinDay();
  const query = { country: "US", term: "panel cuts", rank: null };
  const samples = [addDays(today, -1), today].map((day) => ({
    ...query, day, checkedAt: day + "T00:00:00Z", returned: 0, top: [],
  }));
  const legacy = { ...query, day: addDays(today, -2) };
  const files = new Map<string, unknown>([
    [configPath(), { apps: { "42": {} } }],
    [runStatusPath(), { activeAppIds: ["42"] }],
    [keywordsPath("42", legacy.day), [legacy]],
  ]);
  for (const sample of samples) {
    const file = "data/42/keyword-lab/IOS-" + sample.day.slice(0, 7) + ".json";
    files.set(file, [...((files.get(file) as unknown[]) ?? []), sample]);
  }
  db.readJson.mockImplementation((path: string, fallback: unknown) => files.get(path) ?? fallback);
  const workspace = await run("workspace", { appId: "42", country: "US", platform: "IOS" });
  expect(workspace.samples).toEqual([samples[1]]);
  expect(workspace.history).toEqual([legacy, ...samples.map(({ day, checkedAt }) => ({ ...query, day, checkedAt, returned: 0 }))]);
});

test.each([-1, 0])("an unreadable check suppresses an ambiguous score and keeps measured history from day %i", async (offset) => {
  const day = berlinDay(), previous = addDays(day, offset);
  const old = {
    country: "us", term: "panel cuts", day: previous, checkedAt: previous + "T08:00:00Z", rank: 3, returned: 8, top: [],
  };
  const failed = { ...old, day, country: "US", checkedAt: "" };
  const files = new Map<string, unknown>([
    [configPath(), { apps: { "42": {} } }],
    [runStatusPath(), { activeAppIds: ["42"] }],
    [keywordsPath("42", previous), [old]],
    ["data/42/keyword-lab/IOS-" + day.slice(0, 7) + ".json", [failed]],
  ]);
  db.readJson.mockImplementation((p: string, fallback: unknown) => files.get(p) ?? fallback);
  const workspace = await run("workspace", { appId: "42", country: "US", platform: "IOS" });
  expect(workspace.samples).toEqual([]);
  expect(workspace.history).toMatchObject([{ day: previous, rank: 3, checkedAt: old.checkedAt }]);
});

test("a scheduled check on the wrong Berlin day cannot displace measured history", async () => {
  const day = berlinDay();
  const manual = { country: "US", term: "panel cuts", day, checkedAt: day + "T08:00:00Z", rank: 3, returned: 20, top: [] };
  const scheduled = { ...manual, country: "us", rank: 12, checkedAt: day + "T23:15:00Z" };
  const legacy = { term: "sheets", country: "US", day, rank: 7 };
  const files = new Map<string, unknown>([
    [configPath(), { apps: { "42": {} } }],
    [runStatusPath(), { activeAppIds: ["42"] }],
    [keywordsPath("42", day), [scheduled, legacy, { ...legacy, term: "invalid", checkedAt: day }]],
    ["data/42/keyword-lab/IOS-" + day.slice(0, 7) + ".json", [manual]],
  ]);
  db.readJson.mockImplementation((p: string, fallback: unknown) => files.get(p) ?? fallback);
  const workspace = await run("workspace", { appId: "42", country: "US", platform: "IOS" });
  expect(workspace.samples).toEqual([]);
  expect(workspace.history).toContainEqual(expect.objectContaining({ term: manual.term, rank: 3, checkedAt: manual.checkedAt }));
  expect(workspace.history).toContainEqual(legacy);
  expect(workspace.history).toHaveLength(2);
});

test.each([
  ["07:00", 3],
  ["08:00", 3],
  ["09:00", 12],
])("uses the freshest position and only full samples for scores (scheduled at %s)", async (time, rank) => {
  const day = berlinDay();
  const base = { country: "US", term: "panel cuts", day, returned: 150 };
  const full = { ...base, rank: 3, checkedAt: day + "T08:00:00.000Z", top: [] };
  const scheduled = { ...base, country: "us", rank: 12, checkedAt: day + "T" + time + ":00.000Z" };
  const files = new Map<string, unknown>([
    [configPath(), { apps: { "42": {} } }],
    [runStatusPath(), { activeAppIds: ["42"] }],
    [keywordsPath("42", day), [scheduled]],
    ["data/42/keyword-lab/IOS-" + day.slice(0, 7) + ".json", [full]],
  ]);
  db.readJson.mockImplementation((p: string, fallback: unknown) => files.get(p) ?? fallback);
  const workspace = await run("workspace", { appId: "42", country: "US", platform: "IOS" });
  expect(workspace.samples).toEqual([full]);
  expect(workspace.history).toMatchObject([{ rank, checkedAt: rank === 12 ? scheduled.checkedAt : full.checkedAt }]);
});
