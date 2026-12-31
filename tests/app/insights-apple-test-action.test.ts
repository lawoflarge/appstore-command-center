import { beforeEach, expect, it, vi } from "vitest";
import { checkPageTest } from "@/app/insights/actions";
import { appMetaPath, configPath, runStatusPath } from "@/lib/store/paths";

const stubs = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ auth: stubs.auth }));
vi.mock("@/env", () => ({ env: () => ({}) }));
vi.mock("@/lib/asc/jwt", () => ({ ascKeyFromEnv: () => ({}) }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => ({ readJson: stubs.read }) }));
vi.mock("@/lib/sources/apple-page-test", () => ({ fetchApplePageTest: stubs.fetch }));
vi.mock("@/lib/dates", () => ({ berlinDay: () => "2026-03-01" }));

const meta = { appId: "123", hidden: false, archived: false };
const now = { activeAppIds: ["123"] };
function seed(config: unknown, status: unknown = now, app: unknown = meta) {
  stubs.read.mockImplementation((path: string) => {
    if (path === configPath()) return config;
    if (path === runStatusPath()) return status;
    if (path === appMetaPath("123")) return app;
    throw Error("Unexpected read");
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  stubs.auth.mockResolvedValue({ user: {} });
  seed({ apps: {} });
});

it("rejects malformed or unsigned requests before reading the private store", async () => {
  for (const id of ["", "007", "0", "0x12", "1234567890123", "../123", "123?limit=1", ["123"]]) {
    expect(await checkPageTest(id as string)).toBeNull();
  }
  expect(stubs.auth).not.toHaveBeenCalled();
  stubs.auth.mockResolvedValueOnce(null);
  expect(await checkPageTest("123")).toBeNull();
  expect(stubs.read).not.toHaveBeenCalled();
  expect(stubs.fetch).not.toHaveBeenCalled();
});

it("fails closed for missing evidence of ownership, hidden apps and invalid transfers", async () => {
  for (const status of [null, {}, { activeAppIds: "123" }, { activeAppIds: ["321"] }, { perApp: { 123: {} } }]) {
    seed({ apps: {} }, status);
    expect(await checkPageTest("123")).toBeNull();
  }
  for (const app of [null, { appId: "456" }, { ...meta, hidden: true }, { ...meta, archived: true }]) {
    seed({ apps: {} }, now, app);
    expect(await checkPageTest("123")).toBeNull();
  }
  for (const config of [null, {}, { apps: [] }, { apps: false }]) {
    seed(config);
    expect(await checkPageTest("123")).toBeNull();
  }
  for (const entry of [null, [], 1, { archived: true }, { hidden: true }, { countFrom: "2026-02-29" },
    { countFrom: "2026-03-02" }]) {
    seed({ apps: { 123: entry } });
    expect(await checkPageTest("123")).toBeNull();
  }
  expect(stubs.fetch).not.toHaveBeenCalled();
});

it("passes an inclusive cutoff and distinguishes no test from an unavailable lookup", async () => {
  const snapshot = { test: null, checkedAt: "2026-03-01T10:12:00Z" };
  stubs.fetch.mockResolvedValue(snapshot);
  expect(await checkPageTest("123")).toEqual(snapshot);
  expect(stubs.fetch).toHaveBeenLastCalledWith({}, "123", undefined);
  seed({ apps: { 123: { countFrom: "2026-03-01" } } });
  expect(await checkPageTest("123")).toEqual(snapshot);
  expect(stubs.fetch).toHaveBeenLastCalledWith({}, "123", "2026-03-01");
  stubs.fetch.mockRejectedValueOnce(Error("Provider details"));
  expect(await checkPageTest("123")).toBeNull();
  stubs.read.mockRejectedValueOnce(Error("Store details"));
  expect(await checkPageTest("123")).toBeNull();
  expect(stubs.fetch).toHaveBeenCalledTimes(3);
});
