import { beforeEach, expect, test, vi } from "vitest";
import { run } from "@/lib/keyword-lab/service";
import { actions } from "@/lib/keyword-lab/contract";
import { configPath, runStatusPath } from "@/lib/store/paths";
import { addDays } from "@/lib/dates";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
const files = new Map<string, unknown>();
const referrals = "data/keyword-lab/apple-referrals.json";
const search = "data/keyword-lab/google-search.json";
const starts = ["2026-01-05", "2026-01-12", "2026-01-19", "2026-01-26"];
const at = "2026-02-05T12:15:00.000Z";
const apple = () => ({ starts, apps: [
  { id: "42", at, data: { downloads: {
    [starts[0]]: { chatGPT: 2, tiktokApp: 1, tiktokLink: 1 }, [starts[1]]: {}, [starts[2]]: null,
  }, views: { [starts[0]]: { geminiWeb: 3 } } } },
  { id: "43", at, data: { downloads: { [starts[3]]: { chatGPT: 8 } }, views: {} } },
] });
const google = () => {
  const web = Array.from({ length: 28 }, (_, i) => ({ day: addDays(starts[0], i), clicks: 0, impressions: 1 }));
  return {
    property: "lawoflarge.app", exportedAt: at, previous: null,
    current: { web, ai: web, pages: ["42", "43"].map(id => ({
      appId: id, path: "/en/apps/x" + id, web: { clicks: 0, impressions: 22, position: 4 },
      ai: { clicks: 0, impressions: 4 }, detail: null,
    })) },
  };
};
beforeEach(() => {
  vi.clearAllMocks();
  files.clear();
  files.set(configPath(), { apps: {} });
  files.set(runStatusPath(), { activeAppIds: ["42", "43", "44"] });
  files.set(search, google());
  files.set(referrals, apple());
  db.readJson.mockImplementation(async (path: string, fallback: unknown) => files.get(path) ?? fallback);
});

test("separates sources, campaign overlaps and page views without pooling conflicting or missing weeks", async () => {
  const r = await run("sourceCoverage", {}, true);
  expect(r.apps).toBe(3);
  expect(r.apple).toMatchObject({
    from: "2026-01-05", through: "2026-02-01", checkedApps: 2, eligibleWeeks: 8,
    downloadWeeks: 3, viewWeeks: 1, namedDownloads: 2, namedViews: 1, downloadTies: 1, viewTies: 0,
  });
  const a = r.apple?.disclosures;
  expect(a).toHaveLength(5);
  expect(a?.find(r => r.appId === "42" && r.source === "chatGPT")?.weekly).toEqual(
    starts.map((week, i) => ({ week, downloads: i === 0 ? 2 : null, views: null })),
  );
  expect(a).toContainEqual(expect.objectContaining({ appId: "42", source: "chatGPT", downloads: 2, views: null }));
  expect(a).toContainEqual(expect.objectContaining({ appId: "42", source: "geminiWeb", downloads: null, views: 3 }));
  expect(a?.filter(x => x.source.startsWith("tiktok")).map(x => x.downloads)).toEqual([1, 1]);
  expect(r.google?.pages).toHaveLength(2);
  expect(r.google?.pages[0]).toMatchObject({ appId: "42", queries: null, ai: { impressions: 4 }, web: { clicks: 0 } });
  expect(db.writeJson).not.toHaveBeenCalled();
  expect(db.readJson.mock.calls.filter(([p]) => p === search)).toHaveLength(1);
  expect(db.readJson.mock.calls.filter(([p]) => p === referrals)).toHaveLength(1);
});

test("applies active visibility and transfer dates before calculating any totals", async () => {
  for (const settings of [{ hidden: true }, { archived: true }]) {
    files.set(configPath(), { apps: { 42: { countFrom: starts[1] }, 43: settings } });
    const r = await run("sourceCoverage", {});
    expect(r.apps).toBe(2);
    expect(r.visibleIds).toEqual(["42", "44"]);
    expect(r.apple).toMatchObject({ eligibleWeeks: 3, downloadWeeks: 1, viewWeeks: 0, disclosures: [] });
    expect(r.google?.pages).toEqual([]);
    expect(JSON.stringify(r)).not.toContain("x43");
  }
  files.set(configPath(), { apps: { 42: { countFrom: "invalid" } } });
  files.set(runStatusPath(), { activeAppIds: ["42", "44"] });
  const r = await run("sourceCoverage", {});
  expect(r.apple).toBeNull();
  expect(r.google?.pages).toEqual([]);
});

test("keeps unavailable and malformed evidence separate and never uses a fallback source", async () => {
  files.delete(search);
  expect((await run("sourceCoverage", {})).google).toBeNull();
  files.delete(referrals);
  expect((await run("sourceCoverage", {})).apple).toBeNull();
  files.set(search, { ...google(), property: "example.com" });
  await expect(run("sourceCoverage", {})).rejects.toThrow("Invalid search evidence");
  files.set(search, google());
  const a = apple();
  for (const broken of [
    { ...a, starts: starts.slice(1) }, { ...a, starts: [...starts].reverse() },
    { ...a, starts: starts.map(d => addDays(d, 1)) }, { ...a, starts: ["wrong", ...starts.slice(1)] },
    { ...a, apps: [...a.apps, a.apps[0]] }, { ...a, apps: [{ ...a.apps[0], at: "2099-12-01T00:00:00Z" }] },
    { ...a, apps: [{ ...a.apps[0], at: "2026-02-01T23:59:59Z" }] },
    ...[{ [starts[0]]: { unknown: 5 } }, { [starts[0]]: { chatGPT: -1 } },
      { [starts[0]]: { chatGPT: 0 } }, { "2026-02-02": { chatGPT: 1 } }].map(downloads =>
      ({ ...a, apps: [{ ...a.apps[0], data: { downloads, views: {} } }] })),
  ]) {
    files.set(referrals, broken);
    await expect(run("sourceCoverage", {})).rejects.toThrow("Invalid referral evidence");
  }
  expect(actions.sourceCoverage.safeParse({ appId: "42" }).success).toBe(false);
});
