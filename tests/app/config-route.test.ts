import { test, expect, vi } from "vitest";
import { applyConfigPatch } from "@/app/api/config/logic";
import { POST } from "@/app/api/config/route";
import type { Config } from "@/lib/store/paths";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ auth: mocks.auth }));
vi.mock("@/lib/store/store", () => ({
  ghBackendFromEnv: () => ({}),
  makeStore: () => ({ writeJson: mocks.writeJson }),
}));

function request(body: unknown, origin = "https://example.test", type = "application/json") {
  return new Request("https://example.test/api/config", {
    method: "POST", headers: { origin, "content-type": type }, body: JSON.stringify(body),
  });
}

test("settings checks the session, origin and editable fields before a private write", async () => {
  mocks.writeJson.mockClear();
  mocks.auth.mockResolvedValueOnce(null).mockResolvedValue({ user: {} });
  const patch = { appId: "1", archived: true };
  expect((await POST(request(patch))).status).toBe(401);
  expect((await POST(request(patch, "https://other.test"))).status).toBe(403);
  expect((await POST(request(patch, undefined, "application/jsonp"))).status).toBe(403);
  for (const bad of [
    { appId: "1" }, { ...patch, appId: "__proto__" }, { ...patch, countFrom: "1998-01-01" },
    { ...patch, hidden: "false" }, { ...patch, keywords: [] }, { ...patch, previousKeywords: [] },
  ]) expect((await POST(request(bad))).status).toBe(400);
  expect(mocks.writeJson).not.toHaveBeenCalled();
});

test("archiving on a retried write keeps the latest watchlist and transfer cutoff", async () => {
  mocks.auth.mockResolvedValue({ user: {} });
  const latest = { hidden: true, archived: false, countFrom: "2026-10-10", keywords: [{ country: "us", term: "layout" }] };
  mocks.writeJson.mockImplementationOnce(async (_path, _data, _message, merge: (cfg: Config) => Config) => {
    expect(merge({ apps: {} }).apps["1"].archived).toBe(true);
    const saved = merge({ apps: { "1": latest, "2": latest } });
    expect(saved.apps).toEqual({ "1": { ...latest, archived: true }, "2": latest });
  });
  const response = await POST(request({ appId: "1", archived: true }));
  expect(await response.json()).toEqual({ ok: true });
});

test("a stale Settings tab cannot overwrite a watch added by Keyword Lab", async () => {
  mocks.auth.mockResolvedValue({ user: {} });
  const watch = { country: "us", term: "board" };
  const item = { hidden: true, archived: true, keywords: [watch] };
  mocks.writeJson.mockImplementationOnce(async (_path, _data, _message, merge: (cfg: Config) => Config) => {
    expect(merge({ apps: { "1": item } }).apps["1"]).toEqual({ ...item, keywords: [] });
    merge({ apps: { "1": { ...item, keywords: [watch, { ...watch, term: "layout" }] } } });
  });
  const response = await POST(request({ appId: "1", previousKeywords: [watch], keywords: [] }));
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain("layout");
});

test("applyConfigPatch sets visibility + keywords per app", () => {
  const next = applyConfigPatch({ apps: {} }, { appId: "1", hidden: true, keywords: [{ term: "x", country: "de" }] });
  expect(next.apps["1"]).toEqual({ hidden: true, archived: false, keywords: [{ term: "x", country: "de" }] });
});

// countFrom (app transfer cutoff) is set by hand in data/config.json and is not editable from
// Settings. Saving keywords or visibility must keep it: dropping it would let the next collection
// write the previous owner's history again.
test("applyConfigPatch keeps an app's countFrom when Settings patches it", () => {
  const cfg = { apps: { "1": { hidden: false, archived: false, keywords: [], countFrom: "2026-11-01" } } };
  const next = applyConfigPatch(cfg, { appId: "1", keywords: [{ term: "expense tracker", country: "us" }] });
  expect(next.apps["1"].countFrom).toBe("2026-11-01");
  expect(applyConfigPatch(cfg, { appId: "1", hidden: true }).apps["1"].countFrom).toBe("2026-11-01");
});
