import { test, expect, vi } from "vitest";

test("cron route rejects without CRON_SECRET", async () => {
  vi.stubGlobal("process", { ...process, env: { ...process.env, CRON_SECRET: "s3cret" } });
  const { GET } = await import("@/app/api/cron/route");
  const res = await GET(new Request("http://x/api/cron"));
  expect(res.status).toBe(401);
});

vi.mock("@/lib/runCollection", () => ({ planCronBatch: vi.fn(), runCronBatch: vi.fn() }));

test("cron logs contain counts only and reject invalid overrides before collection", async () => {
  const { GET } = await import("@/app/api/cron/route");
  const { planCronBatch, runCronBatch } = await import("@/lib/runCollection");
  const credential = crypto.randomUUID();
  vi.stubEnv("CRON_SECRET", credential);
  vi.stubEnv("CRON_APP_BATCH", "-1");
  const req = (query = "") => new Request("http://x/api/cron" + query, {
    headers: { authorization: "Bearer " + credential },
  });
  expect((await GET(req("?batch=nan"))).status).toBe(400);
  expect(planCronBatch).not.toHaveBeenCalled();
  const discovery = { day: "2026-12-15", apps: [{
    appId: "1", name: "Private listing", bundleId: "com.example.one", sku: "1",
    firstSeen: "2026-12-15", hidden: false, archived: false, releases: [],
  }] };
  vi.mocked(planCronBatch).mockResolvedValue({ batch: ["1"], batchOf: 2, discovery });
  vi.mocked(runCronBatch).mockResolvedValue({
    status: { lastRun: "", lastSuccess: "", perApp: {
      "1": { reviews: { ok: false, at: "", error: "internal details" } },
    } },
    admob: { ok: false, error: "private service info" },
    subscriptions: { ok: true, products: 2, reportDate: "2026-12-14" },
  });
  const res = await GET(req());
  expect(planCronBatch).toHaveBeenCalledWith(4, null);
  expect(runCronBatch).toHaveBeenCalledWith(["1"], discovery);
  expect(await res.json()).toEqual({
    ok: true, batchSize: 1, batchOf: 2, failedApps: 1, admobOk: false, subscriptionsOk: true,
  });
  // This app was archived after planning. Its retained failure belongs only to its history.
  vi.mocked(runCronBatch).mockResolvedValueOnce({
    status: { lastRun: "", lastSuccess: "", activeAppIds: [], perApp: {
      "1": { analytics: { ok: false, at: "", error: "historical" } },
    } },
    admob: { ok: true, rows: 0 },
    subscriptions: { ok: true, products: 0, reportDate: "2026-12-14" },
  });
  expect(await (await GET(req())).json()).toMatchObject({ ok: true, batchSize: 0, failedApps: 0 });
  vi.mocked(runCronBatch).mockRejectedValueOnce(new Error("internal exception"));
  const failed = await GET(req("?batch=0"));
  expect(planCronBatch).toHaveBeenLastCalledWith(4, 0);
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain("internal exception");
  vi.unstubAllEnvs();
});
