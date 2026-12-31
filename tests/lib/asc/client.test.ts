import { test, expect, vi, afterEach } from "vitest";
import { gzipSync } from "node:zlib";
import { ascGetJson, ascGetAllPages, ascGetGzipTsv, parseTsv } from "@/lib/asc/client";

vi.mock("@/lib/asc/jwt", () => ({
  signAscToken: () => "test-token",
}));

const key = { keyId: "k", issuerId: "i", privateKey: "p" };

afterEach(() => vi.restoreAllMocks());

test("ascGetAllPages follows links.next", async () => {
  const pages = [
    { data: [{ id: "1" }], links: { next: "https://api/next" } },
    { data: [{ id: "2" }], links: {} },
  ];
  let i = 0;
  vi.stubGlobal("fetch", vi.fn(async () =>
    new Response(JSON.stringify(pages[i++]), { status: 200 })));
  const rows = await ascGetAllPages(key, "https://api/start");
  expect(rows.map((r: any) => r.id)).toEqual(["1", "2"]);
});

test("ascGetGzipTsv parses gzipped TSV with header", async () => {
  const tsv = "Units\tCountry Code\n5\tDE\n3\tNL\n";
  vi.stubGlobal("fetch", vi.fn(async () =>
    new Response(gzipSync(Buffer.from(tsv)), { status: 200 })));
  const rows = await ascGetGzipTsv(key, "https://api/sales");
  expect(rows).toEqual([
    { "Units": "5", "Country Code": "DE" },
    { "Units": "3", "Country Code": "NL" },
  ]);
});

test("ascGetGzipTsv returns [] on 404 (no report yet)", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
  expect(await ascGetGzipTsv(key, "https://api/sales")).toEqual([]);
});

test("ascGetJson throws with status and url on non-ok", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })));
  await expect(ascGetJson(key, "https://api/x")).rejects.toThrow(/ASC 500 https:\/\/api\/x: boom/);
});

test("ascGetGzipTsv throws on non-404 error", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 403 })));
  await expect(ascGetGzipTsv(key, "https://api/s")).rejects.toThrow(/ASC 403/);
});

test("parseTsv strips CRLF and handles header-only/empty", () => {
  expect(parseTsv("A\tB\r\n5\tDE\r\n")).toEqual([{ A: "5", B: "DE" }]);
  expect(parseTsv("A\tB\r\n")).toEqual([]);
  expect(parseTsv("")).toEqual([]);
});

test("JSON pagination keeps redirects disabled on the first and subsequent pages", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [1], links: { next: "?cursor=2" }, meta: { paging: { total: 2 } } }))
    .mockResolvedValueOnce(Response.json({ data: [2], meta: { paging: { total: 2 } } }));
  vi.stubGlobal("fetch", request);
  await expect(ascGetAllPages(key, "/v1/apps", { requireTotal: true })).resolves.toEqual([1, 2]);
  expect(request.mock.calls.map(([, options]) => options.redirect)).toEqual(["error", "error"]);
});

test("strict pagination stops before revisiting a cursor or requesting past the declared total", async () => {
  const page = (total: number, next: string) => Response.json({
    data: [1], links: { next }, meta: { paging: { total } },
  });
  const strict = () => ascGetAllPages(key, "/v1/apps", { requireTotal: true });
  const fetcher = vi.fn().mockResolvedValueOnce(page(3, "?cursor=2")).mockResolvedValueOnce(page(3, "?cursor=2"));
  vi.stubGlobal("fetch", fetcher);
  await expect(strict()).rejects.toThrow(/pagination/);
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockReset().mockResolvedValueOnce(page(1, "?cursor=2"));
  await expect(strict()).rejects.toThrow(/pagination/);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("complete snapshots check Apple's total, including empty results and multiple pages", async () => {
  const page = (total: number, data: unknown[], next?: string) =>
    ({ data, links: { next }, meta: { paging: { total } } });
  const start = "https://api/reviews";
  const request = (...pages: unknown[]) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(pages.shift())));
    return ascGetAllPages(key, start, { requireTotal: true });
  };
  await expect(request(page(0, []))).resolves.toEqual([]);
  await expect(request(page(2, [1], start + "?cursor=2"), page(2, [2]))).resolves.toEqual([1, 2]);
  await expect(request({ meta: { paging: { total: 0 } } })).rejects.toThrow();
  await expect(request({ data: [] })).rejects.toThrow();
  await expect(request(page(2, [1]))).rejects.toThrow();
  await expect(request(page(2, [1], start + "?cursor=2"), page(1, [2]))).rejects.toThrow();
  await expect(request(page(2, [1], "https://elsewhere.test/"), page(2, [2]))).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});
