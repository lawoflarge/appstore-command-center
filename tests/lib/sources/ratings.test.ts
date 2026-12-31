import { test, expect, vi, afterEach } from "vitest";
import { collectRatings } from "@/lib/sources/ratings";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("collectRatings keeps confirmed zero counts without lowering the weighted average", async () => {
  const byCountry: Record<string, unknown> = {
    de: { results: [{ trackId: 123, averageUserRating: 4.6, userRatingCount: 100 }] },
    us: { results: [{ trackId: 123, averageUserRating: 4.0, userRatingCount: 100 }] },
    gb: { results: [{ trackId: 123, averageUserRating: 0, userRatingCount: 0 }] },
    nl: { results: [{ trackId: 123, userRatingCount: 0 }] },
  };
  vi.stubGlobal("fetch", vi.fn(async (u: string) => {
    const c = new URL(u).searchParams.get("country")!;
    return new Response(JSON.stringify(byCountry[c]), { status: 200 });
  }));
  const r = await collectRatings("123", ["de", "us", "gb", "nl"], "2026-05-19");
  expect(r.day).toBe("2026-05-19");
  expect(r.byCountry.de).toEqual({ avg: 4.6, count: 100 });
  expect(r.byCountry.gb).toEqual({ avg: 0, count: 0 });
  expect(r.byCountry.nl).toEqual({ avg: 0, count: 0 });
  expect(r.count).toBe(200);
  expect(r.avg).toBeCloseTo(4.3, 5);
});

test("collectRatings skips countries with no result", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })));
  const r = await collectRatings("123", ["de"], "2026-05-19");
  expect(r.byCountry).toEqual({});
  expect(r.count).toBe(0);
  expect(r.avg).toBe(0);
});

test.each([
  ["missing app ID", { userRatingCount: 0 }],
  ["different app", { trackId: 321, userRatingCount: 2, averageUserRating: 5 }],
  ["missing count", { trackId: 123, averageUserRating: 0 }],
  ["null count", { trackId: 123, userRatingCount: null }],
  ["text count", { trackId: 123, userRatingCount: "0" }],
  ["negative count", { trackId: 123, userRatingCount: -1, averageUserRating: 3 }],
  ["fractional count", { trackId: 123, userRatingCount: 1.5, averageUserRating: 3 }],
  ["unsafe count", { trackId: 123, userRatingCount: 2 ** 53, averageUserRating: 4 }],
  ["average without ratings", { trackId: 123, userRatingCount: 0, averageUserRating: 4 }],
  ["missing average", { trackId: 123, userRatingCount: 2 }],
  ["zero average with ratings", { trackId: 123, userRatingCount: 2, averageUserRating: 0 }],
  ["out-of-range average", { trackId: 123, userRatingCount: 2, averageUserRating: 5.1 }],
  ["text average", { trackId: 123, userRatingCount: 2, averageUserRating: "4" }],
])("collectRatings omits a storefront with %s", async (_, hit) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [hit] })));
  const r = await collectRatings("123", ["de"], "2026-05-19");
  expect(r.byCountry).toEqual({});
  expect(r.count).toBe(0);
});

test("lookup includes a matching public release date in Berlin even with no ratings", async () => {
  const fetcher = vi.fn();
  for (const result of [
    { trackId: 123, kind: "software", version: "1.2", currentVersionReleaseDate: "2026-05-16T22:17:00Z" },
    { trackId: 123, version: "1.1", currentVersionReleaseDate: "2026-05-15T00:00:00Z" },
    { trackId: 321, version: "2.0", currentVersionReleaseDate: "2026-05-18T02:11:00Z" },
    { trackId: 123, version: "3.0", currentVersionReleaseDate: "2026-05-19T02:11:00Z" },
    { trackId: 123, version: "4.0", currentVersionReleaseDate: "2026-05-18" },
  ]) fetcher.mockResolvedValueOnce(Response.json({ results: [result] }));
  vi.stubGlobal("fetch", fetcher);
  const rating = await collectRatings("123", ["de", "gb", "us", "fr", "it"], "2026-05-18");
  expect(fetcher).toHaveBeenCalledTimes(5);
  expect(rating.count).toBe(0);
  expect(rating.release).toEqual({ version: "1.2", date: "2026-05-17" });
});

test("the newest iOS instant wins even within one Berlin day", async () => {
  const versions = [
    { kind: "software", version: "1.1", currentVersionReleaseDate: "2026-03-07T23:10:00Z" },
    { kind: "software", version: "1.2", currentVersionReleaseDate: "2026-03-08T11:10:00Z" },
    { kind: "mac-software", version: "3.0", currentVersionReleaseDate: "2026-03-08T12:10:00Z" },
  ];
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{trackId: 123, ...versions.shift()}] })));
  const rating = await collectRatings("123", ["de","us","gb"], "2026-03-08");
  expect(rating.release).toEqual({ version: "1.2", date: "2026-03-08" });
  expect(rating.releaseUTC).toBe("2026-03-08");
});

test("Mac releases remain available to alerts without triggering iOS keyword capture", async () => {
  const hit = { trackId: 123, kind: "mac-software", version: "3.0", currentVersionReleaseDate: "2026-03-08T12:10:00Z" };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [hit] })));
  const rating = await collectRatings("123", ["de"], "2026-03-08");
  expect(rating.release).toEqual({ version: "3.0", date: "2026-03-08" });
  expect(rating.releaseUTC).toBeUndefined();
});

test.each([429, 503])("a failed storefront response (%i) fails the snapshot and stops lookups", async (status) => {
  const mock = vi.fn()
    .mockResolvedValueOnce(Response.json({ results: [{ trackId: 123, averageUserRating: 4, userRatingCount: 2 }] }))
    .mockResolvedValueOnce(new Response("private response", { status }))
    .mockResolvedValue(Response.json({ results: [] }));
  vi.stubGlobal("fetch", mock);
  await expect(collectRatings("123", ["us", "gb", "de"], "2026-05-19"))
    .rejects.toThrow(new RegExp(`^Storefront ratings unavailable \\(HTTP ${status}\\)$`));
  expect(mock).toHaveBeenCalledTimes(2);
});

test("a successful response without a result list is not an empty storefront", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "private response" })));
  await expect(collectRatings("123", ["us"], "2026-05-19")).rejects.toThrow(/^Invalid storefront ratings response$/);
});

test("malformed HTTP 200 bodies do not reach the stored sync error", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("private response")));
  await expect(collectRatings("123", ["us"], "2026-05-19")).rejects.toThrow(/^Invalid storefront ratings response$/);
});
