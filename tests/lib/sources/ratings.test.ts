import { test, expect, vi, afterEach } from "vitest";
import { collectRatings } from "@/lib/sources/ratings";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("collectRatings aggregates per-country into a RatingPoint", async () => {
  const byCountry: Record<string, any> = {
    de: { results: [{ averageUserRating: 4.6, userRatingCount: 100 }] },
    us: { results: [{ averageUserRating: 4.0, userRatingCount: 100 }] },
  };
  vi.stubGlobal("fetch", vi.fn(async (u: string) => {
    const c = new URL(u).searchParams.get("country")!;
    return new Response(JSON.stringify(byCountry[c]), { status: 200 });
  }));
  const r = await collectRatings("123", ["de", "us"], "2026-05-19");
  expect(r.day).toBe("2026-05-19");
  expect(r.byCountry.de).toEqual({ avg: 4.6, count: 100 });
  expect(r.count).toBe(200);
  expect(r.avg).toBeCloseTo(4.3, 5);
});

test("collectRatings skips countries with no result", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })));
  const r = await collectRatings("123", ["de"], "2026-05-19");
  expect(r.count).toBe(0);
  expect(r.avg).toBe(0);
});

test("lookup includes a matching public release date in Berlin even with no ratings", async () => {
  const fetcher = vi.fn();
  for (const result of [
    { trackId: 123, version: "1.2", currentVersionReleaseDate: "2026-05-16T22:17:00Z" },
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
