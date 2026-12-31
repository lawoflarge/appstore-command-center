import { beforeEach, expect, it, vi } from "vitest";
import type { RunStatus } from "@/lib/store/paths";

const mocks = vi.hoisted(() => ({
  subscriptions: vi.fn(), admob: vi.fn(), daily: vi.fn(), discover: vi.fn(),
  store: { readJson: vi.fn(), upsertKeyedArray: vi.fn(), writeJson: vi.fn() },
}));
vi.mock("@/env", () => ({ env: () => ({ ASC_VENDOR_NUMBER: "sample-vendor" }) }));
vi.mock("@/lib/asc/jwt", () => ({ ascKeyFromEnv: () => ({}), signAscToken: () => "sample-token" }));
vi.mock("@/lib/store/store", () => ({ makeStore: () => mocks.store, ghBackendFromEnv: () => ({}) }));
vi.mock("@/lib/orchestrator", () => ({ runDailyCollection: mocks.daily }));
vi.mock("@/lib/sources/apps", () => ({ discoverApps: mocks.discover, ascFetchApps: () => vi.fn() }));
vi.mock("@/lib/sources/asc-live", () => ({
  listOngoingRequests: async () => [{ id: "request" }],
  createOngoingRequest: vi.fn(),
  fetchLatestAnalyticsCsv: async () => [{
    report: "App Downloads Standard", processingDate: "2026-06-03",
    segments: ["Date,App Apple Identifier,Download Type,Counts\n2026-06-02,100,First-time download,3"],
  }],
}));
vi.mock("@/lib/sources/admob", () => ({ admobConfigured: () => true, collectAdmobReport: mocks.admob }));
vi.mock("@/lib/sources/subscriptions", () => ({ ascFetchSubscriptionsTsv: () => vi.fn(), collectSubscriptionsInto: mocks.subscriptions }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.store.readJson.mockResolvedValue({ apps: {} });
  mocks.store.upsertKeyedArray.mockResolvedValue(undefined);
  mocks.store.writeJson.mockResolvedValue(undefined);
  mocks.admob.mockResolvedValue({ rows: [], coverage: { startDay: "2026-07-10", endDay: "2026-10-10", completeThroughDay: "2026-10-09", reportingTimeZone: "Europe/Berlin", currencyCode: "EUR", collectedAt: "2026-10-10T12:00:00Z" } });
  mocks.discover.mockResolvedValue([{ appId: "100" }, { appId: "200" }]);
  mocks.daily.mockResolvedValue({ lastRun: "2026-10-10T12:00:00Z", lastSuccess: "", perApp: {} });
  mocks.subscriptions.mockResolvedValue({ ok: true, reportDate: "2026-10-09", products: 1 });
});

it("pins the Berlin snapshot at invocation without shifting upstream report windows", async () => {
  const { runCronBatch } = await import("@/lib/runCollection");
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-06-30T22:15:00Z"));
    await runCronBatch(["100"]);
    const [{ day, deps }] = mocks.daily.mock.calls[0];
    expect(day).toBe("2026-07-01");
    expect(mocks.admob.mock.calls[0][2]).toBe("2026-06-30");
    expect(mocks.subscriptions.mock.calls[0][2]).toBe("2026-06-30");
    vi.setSystemTime(new Date("2026-07-01T22:15:00Z"));
    await deps.discoverApps();
    expect(mocks.discover.mock.calls[0][1]).toBe(day);
  } finally {
    vi.useRealTimers();
  }
});

it("only accepts a daily report for the requested app", async () => {
  const { runCronBatch } = await import("@/lib/runCollection");
  await runCronBatch(["100", "200"]);
  const [{ deps }] = mocks.daily.mock.calls[0];
  expect(await deps.collectAnalytics("100")).toMatchObject({ "2026-06-02": { downloads: 3 } });
  await expect(deps.collectAnalytics("200")).rejects.toThrow("No valid daily analytics deliveries");
});

it.each([null, 0])("reuses the full discovery for one cron request and rechecks config after planning (override %s)", async override => {
  const { planCronBatch, runCronBatch } = await import("@/lib/runCollection");
  mocks.store.readJson.mockResolvedValueOnce({ apps: { "200": { archived: true } } })
    .mockResolvedValueOnce(cfgWith("2026-11-01"));
  if (override === null) mocks.store.writeJson.mockImplementationOnce(async (_path, _value, _message, merge) => merge(null));
  const { batch, discovery } = await planCronBatch(4, override);
  expect(batch).toEqual(["100"]);
  await runCronBatch(batch, discovery);
  const [{ deps }] = mocks.daily.mock.calls[0];
  expect(await deps.discoverApps()).toEqual([{ appId: "100" }, { appId: "200" }]);
  expect(mocks.discover).toHaveBeenCalledTimes(1);
  expect(mocks.subscriptions.mock.calls[0][3]).toEqual({ countFrom: { "200": "2026-11-01" } });
  await planCronBatch(4, 0);
  expect(mocks.discover).toHaveBeenCalledTimes(2);
});

it("rediscovers the apps if a reservation crosses Berlin midnight", async () => {
  const { planCronBatch, runCronBatch } = await import("@/lib/runCollection");
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-30T22:59:59Z"));
    const { batch, discovery } = await planCronBatch(4, 0);
    vi.setSystemTime(new Date("2026-12-30T23:00:00Z"));
    await runCronBatch(batch, discovery);
    await mocks.daily.mock.calls[0][0].deps.discoverApps();
    expect(mocks.discover.mock.calls.map(([, day]) => day)).toEqual(["2026-12-30", "2026-12-31"]);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects an invalid transfer cutoff entered after the cron reservation", async () => {
  const { planCronBatch, runCronBatch } = await import("@/lib/runCollection");
  mocks.store.writeJson.mockImplementationOnce(async (_path, _value, _message, merge) => merge(null));
  const { batch, discovery } = await planCronBatch(1, null);
  mocks.store.readJson.mockResolvedValueOnce(cfgWith("2026-11-1"));
  await expect(runCronBatch(batch, discovery)).rejects.toThrow(/apps\.200\.countFrom/);
  expect(mocks.daily).not.toHaveBeenCalled();
  expect(mocks.admob).not.toHaveBeenCalled();
  expect(mocks.subscriptions).not.toHaveBeenCalled();
});

it("picks the least recently attempted analytics and honors an explicit manual batch", async () => {
  const { planCronBatch } = await import("@/lib/runCollection");
  const saved = {
    lastRun: "", lastSuccess: "",
    perApp: { "100": { analytics: { ok: true, at: "2026-12-15T08:00:00Z" } } },
  };
  mocks.store.writeJson.mockImplementationOnce(async (_path, _value, _message, merge) => merge(saved));
  expect(await planCronBatch(1, null)).toMatchObject({ batch: ["200"], batchOf: 2 });
  expect(await planCronBatch(1, 0)).toMatchObject({ batch: ["100"], batchOf: 2 });
  expect(mocks.store.writeJson).toHaveBeenCalledTimes(1);
});

it("keeps hidden apps in rotation and skips archived apps on automatic and manual refresh", async () => {
  const { planCronBatch, runRefreshStart } = await import("@/lib/runCollection");
  mocks.store.readJson.mockResolvedValue({ apps: {
    "100": { archived: true, hidden: false, keywords: [] },
    "200": { archived: false, hidden: true, keywords: [] },
  } });
  mocks.store.writeJson.mockImplementationOnce(async (_path, _value, _message, merge) => merge(null));
  const active = { batch: ["200"], batchOf: 1 };
  expect(await planCronBatch(4, null)).toMatchObject(active);
  expect(await planCronBatch(4, 0)).toMatchObject(active);
  expect((await runRefreshStart()).appIds).toEqual(["200"]);
});

it("a hard timeout before the first collector finishes cannot pin an entire rotation", async () => {
  const { planCronBatch } = await import("@/lib/runCollection");
  let saved: RunStatus = { lastRun: "", lastSuccess: "", perApp: {} };
  const save = async (_path: string, _value: unknown, _message: string, merge: (previous: RunStatus) => RunStatus) => {
    saved = merge(saved);
  };
  mocks.store.writeJson.mockImplementationOnce(save).mockImplementationOnce(save);
  expect((await planCronBatch(1, null)).batch).toEqual(["100"]);
  expect(saved.lastRun).toBe("");
  expect(saved.perApp).toEqual({});
  expect((await planCronBatch(1, null)).batch).toEqual(["200"]);
});

it("a competing reservation reselects the batch when the store retries", async () => {
  const { planCronBatch } = await import("@/lib/runCollection");
  mocks.store.writeJson.mockImplementationOnce(async (_path, _value, _message, merge) => {
    const first = merge(null);
    const second = merge(first);
    expect(Object.keys(second.cronAttempts)).toEqual(["100", "200"]);
  });
  expect((await planCronBatch(1, null)).batch).toEqual(["200"]);
});

it("collects subscription stock once at refresh start, never for its per-app batches or finish", async () => {
  const { runRefreshStart, runCollectBatch, runFinish } = await import("@/lib/runCollection");
  const start = await runRefreshStart();
  await runCollectBatch(["100"]);
  await runCollectBatch(["200"]);
  await runFinish();
  expect(start.appIds).toEqual(["100", "200"]);
  expect(start.subscriptions).toMatchObject({ ok: true, reportDate: "2026-10-09" });
  expect(mocks.subscriptions).toHaveBeenCalledTimes(1);
  expect(mocks.admob).toHaveBeenCalledTimes(1);
});

it("starts subscriptions and per-app work while account-wide AdMob is still pending", async () => {
  let releaseAdmob!: (report: { rows: never[]; coverage: unknown }) => void;
  mocks.admob.mockReturnValue(new Promise((resolve) => { releaseAdmob = resolve; }));
  const { runCronBatch } = await import("@/lib/runCollection");
  const pending = runCronBatch(["100"]);
  await vi.waitFor(() => {
    expect(mocks.subscriptions).toHaveBeenCalledTimes(1);
    expect(mocks.daily).toHaveBeenCalledTimes(1);
  });
  releaseAdmob({ rows: [], coverage: {} });
  expect((await pending).subscriptions.ok).toBe(true);
});

const cfgWith = (countFrom: string) => ({ apps: { "200": { hidden: false, archived: false, keywords: [], countFrom } } });

it("passes the configured countFrom to the subscription stock collector on every entry point", async () => {
  mocks.store.readJson.mockImplementation(async (p: string, fb: unknown) => (p === "data/config.json" ? cfgWith("2026-11-01") : fb));
  const { runRefreshStart, runCronBatch, runFullCollection } = await import("@/lib/runCollection");
  await runRefreshStart();
  await runCronBatch(["100"]);
  await runFullCollection();
  expect(mocks.subscriptions).toHaveBeenCalledTimes(3);
  for (const call of mocks.subscriptions.mock.calls) expect(call[3]).toEqual({ countFrom: { "200": "2026-11-01" } });
});

it("an invalid countFrom stops every entry point before any collector starts", async () => {
  mocks.store.readJson.mockImplementation(async (p: string, fb: unknown) => (p === "data/config.json" ? cfgWith("2026-11-1") : fb));
  const { runRefreshStart, runCronBatch, runFullCollection, planCronBatch } = await import("@/lib/runCollection");
  for (const run of [() => runRefreshStart(), () => planCronBatch(4, null), () => runCronBatch(["100"]), () => runFullCollection()]) {
    await expect(run()).rejects.toThrow(/apps\.200\.countFrom/);
  }
  expect(mocks.subscriptions).not.toHaveBeenCalled();
  expect(mocks.admob).not.toHaveBeenCalled();
  expect(mocks.daily).not.toHaveBeenCalled();
  expect(mocks.discover).not.toHaveBeenCalled();
  expect(mocks.store.writeJson).not.toHaveBeenCalled();
});

it("does not publish AdMob coverage when a preceding row write fails", async () => {
  mocks.admob.mockResolvedValue({ rows: [{ day: "2026-10-08", appId: "100", adUnit: "unit" }], coverage: {} });
  mocks.store.upsertKeyedArray.mockRejectedValue(new Error("write failed"));
  const { runRefreshStart } = await import("@/lib/runCollection");
  expect((await runRefreshStart()).admob.ok).toBe(false);
  expect(mocks.store.writeJson).not.toHaveBeenCalled();
});
