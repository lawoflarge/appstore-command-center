import { test, expect, vi, afterEach } from "vitest";
import { collectKeywordRanks } from "@/lib/sources/keywords";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("a search service outage is not an unranked result", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 429 }));
  const result = await collectKeywordRanks("123", [{ term: "game", country: "us" }]);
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
  const result = await collectKeywordRanks("123", watch);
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
    [{ term: "rate tracker", country: "de" }, { term: "nope", country: "de" }]);
  expect(r.rows).toMatchObject([
    { term: "rate tracker", country: "de", rank: 2, returned: 2 },
    { term: "nope", country: "de", rank: null, returned: 2 },
  ]);
});

const watch = [{ term: "meter", country: "us" }];

test.each([
  { resultCount: 200, results: [] },
  { resultCount: 0, results: [{ trackId: 123 }] },
  { resultCount: "1", results: [{ trackId: 123 }] },
  { results: [{}, { trackId: 123 }] },
  { results: [{ trackId: -1 }] },
  { results: [{ trackId: 1.5 }] },
  { results: [{ trackId: "123" }] },
  { results: [{ trackId: 123 }, { trackId: 123 }] },
  { results: Array.from({ length: 201 }, (_, i) => ({ trackId: i + 1 })) },
])("rejects malformed or inconsistent search results (case %#)", async (payload) => {
  vi.stubGlobal("fetch", () => Response.json(payload));
  const result = await collectKeywordRanks("123", watch);
  expect(result.rows).toEqual([]);
  expect(result.error).toMatch(/invalid|valid result/);
});

test("distinguishes an empty search from a valid partial or unranked sample", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-31T23:00:01.000Z"));
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ resultCount: 0, results: [] }))
      .mockResolvedValueOnce(Response.json({ results: [{ trackId: 123 }] }))
      .mockResolvedValueOnce(Response.json({ results: [{ trackId: 97 }] })));
    const result = await collectKeywordRanks("123", ["one", "two", "three"].map(term => ({ term, country: "us" })));
    expect(result.error).toBeUndefined();
    expect(result.rows).toMatchObject([
      { rank: null, returned: 0, day: "2027-01-01" },
      { rank: 1, returned: 1, checkedAt: "2026-12-31T23:00:01.000Z", day: "2027-01-01" },
      { rank: null, returned: 1, day: "2027-01-01" },
    ]);
    expect(result.rows[1]).not.toHaveProperty("top");
  } finally { vi.useRealTimers(); }
});

test("keeps adjacent valid searches when one successful HTTP response is corrupt", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ results: [{ trackId: 123 }] }))
    .mockResolvedValueOnce(Response.json({ resultCount: 180, results: [] }))
    .mockResolvedValueOnce(Response.json({ results: [{ trackId: 45 }] }));
  vi.stubGlobal("fetch", request);
  const result = await collectKeywordRanks("123", ["a", "b", "c"].map(term => ({ term, country: "us" })));
  expect(result.rows.map(row => row.term)).toEqual(["a", "c"]);
  expect(result.error).toBeTruthy();
  expect(request.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
});

test("stops a timed-out search without losing prior observations", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ results: [{ trackId: 123 }] }))
    .mockRejectedValueOnce(new DOMException("Timeout", "TimeoutError"));
  vi.stubGlobal("fetch", request);
  const result = await collectKeywordRanks("123", ["a", "b", "c"].map(term => ({ term, country: "us" })));
  expect(result.rows.map(row => row.term)).toEqual(["a"]);
  expect(result.error).toContain("timed out");
  expect(request).toHaveBeenCalledTimes(2);
});
