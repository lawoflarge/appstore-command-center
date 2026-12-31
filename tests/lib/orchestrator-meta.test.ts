import { expect, test } from "vitest";
import { runDailyCollection, type OrchestratorDeps } from "@/lib/orchestrator";
import { appMetaPath, type AppMeta } from "@/lib/store/paths";
import { makeStore } from "@/lib/store/store";

const day = "2026-12-30";
const app: AppMeta = {
  appId: "1", name: "Current", sku: "sku", bundleId: "com.example.one",
  firstSeen: day, hidden: false, archived: false, releases: [],
};
const path = appMetaPath(app.appId);
const deps: OrchestratorDeps = {
  discoverApps: async () => [app],
  collectSales: async () => ({}),
  collectAnalytics: async () => ({}),
  collectReviews: async () => [],
  collectRatings: async () => ({ day, byCountry: {}, avg: 0, count: 0 }),
  collectKeywords: async () => ({ rows: [] }),
  runIntelligence: async () => ({}),
};

function fakeGh(initial?: AppMeta, concurrent?: AppMeta) {
  const reads: string[] = [];
  const writes: (string | null)[] = [];
  let saved = initial ? { value: initial, sha: "original" } : null;
  const store = makeStore({
    async get<T>(key: string) {
      if (key !== path) return null;
      reads.push(key);
      return saved && { value: saved.value as T, sha: saved.sha };
    },
    async put(key, value, sha) {
      if (key !== path) return;
      writes.push(sha);
      if (concurrent && writes.length === 1) {
        saved = { value: concurrent, sha: "concurrent" };
        throw new Error("GH PUT 409 conflict");
      }
      saved = { value: value as AppMeta, sha: "updated" };
    },
  });
  return { store, reads, writes, meta: () => saved?.value };
}

test("metadata needs one read per app on creation and on an unchanged refresh", async () => {
  const gh = fakeGh();
  await runDailyCollection({ day, store: gh.store, deps });
  expect(gh.meta()).toEqual(app);
  await runDailyCollection({ day, store: gh.store, deps });
  expect(gh.reads).toEqual([path, path]);
  expect(gh.writes).toEqual([null]);
});

test("a metadata retry preserves edits made during collection while refreshing the listing", async () => {
  const original = { ...app, name: "Old" };
  const concurrent = {
    ...original, firstSeen: "2026-10-10", hidden: true, archived: true,
    releases: [{ version: "1.1", date: "2026-12-29" }],
  };
  const gh = fakeGh(original, concurrent);
  const status = await runDailyCollection({ day, store: gh.store, deps });
  expect(status.perApp["1"].meta.ok).toBe(true);
  expect(gh.meta()).toEqual({ ...concurrent, name: app.name });
  expect(gh.writes).toEqual(["original", "concurrent"]);
  expect(gh.reads).toHaveLength(2);
});
