import { test, expect, vi, afterEach } from "vitest";
import { collectKeywordRanks } from "@/lib/sources/keywords";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("a search service outage is not an unranked result", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 429 }));
  const result = await collectKeywordRanks("123", [{ term: "game", country: "us" }], "2026-05-19");
  expect(result.rows).toEqual([]);
  expect(result.error).toContain("429");
});

test("keeps valid results around an outage and stops on a rate limit", async () => {
  const search = vi.fn()
    .mockResolvedValueOnce(Response.json({ results: [{ trackId: 123 }] }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ results: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  vi.stubGlobal("fetch", search);
  const watch = ["a", "b", "c", "d", "e"].map(term => ({ term, country: "us" }));
  const result = await collectKeywordRanks("123", watch, "2026-05-19");
  expect(result.rows.map(row => row.term)).toEqual(["a", "c"]);
  expect(result.error).toContain("429");
  expect(search).toHaveBeenCalledTimes(4);
});

test("collectKeywordRanks finds 1-based rank or null", async () => {
  vi.stubGlobal("fetch", vi.fn(async (u: string) => {
    const term = new URL(u).searchParams.get("term");
    const results = term === "rate tracker"
      ? [{ trackId: 999 }, { trackId: 123 }]
      : [{ trackId: 5 }, { trackId: 6 }];
    return new Response(JSON.stringify({ results }), { status: 200 });
  }));
  const r = await collectKeywordRanks("123",
    [{ term: "rate tracker", country: "de" }, { term: "nope", country: "de" }], "2026-05-19");
  expect(r.rows).toEqual([
    { day: "2026-05-19", term: "rate tracker", country: "de", rank: 2 },
    { day: "2026-05-19", term: "nope", country: "de", rank: null },
  ]);
});
