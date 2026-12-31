import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkWeeklyReferrals } from "@/app/app/[appId]/actions";
import { appMetaPath, configPath } from "@/lib/store/paths";

const stubs = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ auth: stubs.auth }));
vi.mock("@/env", () => ({ env: () => ({}) }));
vi.mock("@/lib/asc/jwt", () => ({ ascKeyFromEnv: () => ({}) }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => ({ readJson: stubs.read }) }));
vi.mock("@/lib/sources/weekly-referrals", () => ({ fetchWeeklyReferrals: stubs.fetch }));
vi.mock("@/lib/dates", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/dates")>(), berlinDay: () => "2024-04-12",
}));

function seed(config: unknown, appId = "123") {
  stubs.read.mockImplementation((path: string) => {
    if (path === configPath()) return config;
    if (path === appMetaPath("123")) return { appId };
    throw Error("Unexpected read");
  });
}

describe("private weekly lookup", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    stubs.auth.mockResolvedValue({ user: {} });
    seed({ apps: {} });
  });

  it("requires a session and a numeric, known app with an exact metadata match", async () => {
    for (const id of ["", "abc", "../123", "12/3"]) expect(await checkWeeklyReferrals(id)).toBeNull();
    stubs.auth.mockResolvedValueOnce(null);
    expect(await checkWeeklyReferrals("123")).toBeNull();
    expect(stubs.read).not.toHaveBeenCalled();
    seed({ apps: {} }, "456");
    expect(await checkWeeklyReferrals("123")).toBeNull();
    expect(stubs.fetch).not.toHaveBeenCalled();
  });

  it("blocks a stale bookmark after archive and permits a restored app", async () => {
    seed({ apps: { 123: { archived: true } } });
    expect(await checkWeeklyReferrals("123")).toBeNull();
    expect(stubs.fetch).not.toHaveBeenCalled();
    seed({ apps: { 123: { archived: false } } });
    await checkWeeklyReferrals("123");
    expect(stubs.fetch).toHaveBeenCalledOnce();
  });

  it("fails closed when the transfer cutoff cannot be verified", async () => {
    for (const config of [null, {}, { apps: [] }, { apps: { 123: null } }, { apps: { 123: { countFrom: "2024-02-31" } } }]) {
      seed(config);
      expect(await checkWeeklyReferrals("123")).toBeNull();
    }
    expect(stubs.fetch).not.toHaveBeenCalled();
  });

  it("drops the entire partial transfer week and returns verified counts for later weeks", async () => {
    seed({ apps: { 123: { countFrom: "2024-03-19" } } });
    stubs.fetch.mockResolvedValue({ downloads: { "2024-04-01": { tiktokApp: 5 } }, views: null });
    expect(await checkWeeklyReferrals("123")).toEqual({ downloads: { "2024-04-01": { tiktokApp: 5 } }, views: null });
    expect(stubs.fetch).toHaveBeenCalledWith({}, "123", ["2024-04-01", "2024-03-25"]);
  });

  it("returns no provider error details", async () => {
    stubs.fetch.mockRejectedValue(new Error("private provider response"));
    expect(await checkWeeklyReferrals("123")).toBeNull();
  });
});
