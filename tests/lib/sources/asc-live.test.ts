import { test, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("node:https", () => ({ get }));
vi.mock("@/lib/asc/jwt", () => ({ signAscToken: () => "fixture" }));

afterEach(() => {
  get.mockReset();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.restoreAllMocks();
});

const key = { keyId: "k", issuerId: "i", privateKey: "p" };
const dl = "App Downloads Standard", eng = "App Store Discovery and Engagement Standard";
const instances = (report: string) => "/v1/analyticsReports/" + report + "/instances";
const segments = (id: string) => "/v1/analyticsReportInstances/" + id + "/segments";
const daily = (id: string, day: string) => ({ id, attributes: { granularity: "DAILY", processingDate: day } });
const csv = (day: string, n: number) => "Date,Counts,Download Type\n" + day + "," + n + ",First-time download\n";

async function setup() {
  const routes = new Map<string, unknown[]>([
    ["/v1/analyticsReportRequests/req1/reports", [
      { id: "dl", attributes: { name: dl } }, { id: "eng", attributes: { name: eng } },
      { id: "noise", attributes: { name: "Bluetooth LE Scans" } },
    ]],
    [instances("dl"), [daily("new", "2026-07-01"), daily("old", "2026-06-29")]],
    [instances("eng"), []],
  ]);
  const bodies = new Map<string, { bytes: Buffer; status: number }>();
  function part(id: string, text: string | Buffer, status = 200) {
    const bytes = typeof text === "string" ? gzipSync(text) : text;
    const url = "https://example.s3.us-west-2.amazonaws.com/" + id;
    bodies.set(url, { bytes, status });
    return { id, attributes: { url, sizeInBytes: bytes.length, checksum: createHash("md5").update(bytes).digest("hex") } };
  }
  routes.set(segments("new"), [part("a", csv("2026-07-01", 7))]);
  routes.set(segments("old"), [part("b", csv("2026-06-29", 4))]);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const api = vi.fn(async (url: string) => {
    const raw = bodies.get(url);
    if (raw) return new Response(new Uint8Array(raw.bytes), { status: raw.status });
    const target = new URL(url);
    const data = routes.get(target.pathname);
    if (!data) return new Response("private response", { status: 500 });
    // Deliberately return one delivery per page.
    const paged = target.pathname.endsWith("/instances");
    const i = Number(target.searchParams.get("cursor") || 0);
    if (paged && i + 1 < data.length) target.searchParams.set("cursor", String(i + 1));
    return Response.json({
      data: paged ? data.slice(i, i + 1) : data,
      links: { next: paged && i + 1 < data.length ? target.href : null },
      meta: { paging: { total: data.length } },
    });
  });
  vi.stubGlobal("fetch", api);
  get.mockImplementation((url, _options, callback) => {
    const body = bodies.get(url.href)!;
    callback(Object.assign(Readable.from([body.bytes]), {
      statusCode: body.status, headers: { "content-length": String(body.bytes.length) },
    }));
    return new EventEmitter();
  });
  const { fetchLatestAnalyticsCsv } = await import("@/lib/sources/asc-live");
  return { routes, part, read: () => fetchLatestAnalyticsCsv(key, "req1"), api, warn };
}

test("reads every page, retains distinct daily instances and all their partitions", async () => {
  const { routes, part, read, api } = await setup();
  routes.set(instances("dl"), [
    daily("old", "2026-06-29"), { id: "week", attributes: { processingDate: "2026-07-01", granularity: "WEEKLY" } },
    ...Array.from({ length: 14 }, () => daily("new", "2026-07-01")),
  ]);
  routes.set(segments("new"), [part("s1", csv("2026-07-01", 5)), part("s2", csv("2026-07-01", 2))]);
  routes.set(instances("eng"), [daily("views", "2026-07-01")]);
  const impressions = "Date,Counts,Event\n2026-07-01,10,Impression\n";
  routes.set(segments("views"), [part("s3", impressions)]);
  expect(await read()).toEqual([
    { report: dl, processingDate: "2026-07-01", segments: [csv("2026-07-01", 5), csv("2026-07-01", 2)] },
    { report: dl, processingDate: "2026-06-29", segments: [csv("2026-06-29", 4)] },
    { report: eng, processingDate: "2026-07-01", segments: [impressions] },
  ]);
  expect(api.mock.calls.every(([url]) => url.startsWith("https://api.appstoreconnect.apple.com/v1/") &&
    !url.includes("/week/") && !url.includes("/noise/"))).toBe(true);
});

test("limits the complete sorted instance list to the newest fourteen", async () => {
  const { routes, part, read } = await setup();
  const days = Array.from({ length: 15 }, (_, i) => "2026-06-" + String(i + 1).padStart(2, "0"));
  routes.set(instances("dl"), days.map(day => daily(day, day)));
  for (const day of days) routes.set(segments(day), [part(day, csv(day, 1))]);
  expect((await read()).map(row => row.processingDate)).toEqual(days.slice(1).reverse());
});

test("a split cutoff date never selects just one of two competing deliveries", async () => {
  const { routes, part, read } = await setup();
  const newer = Array.from({ length: 13 }, (_, i) => "2026-06-" + String(i + 10));
  for (const day of newer) routes.set(segments(day), [part(day, csv(day, 1))]);
  const tied = [daily("low", "2026-06-09"), daily("high", "2026-06-09")];
  routes.set(segments("low"), [part("low", csv("2026-06-08", 5))]);
  routes.set(segments("high"), [part("high", csv("2026-06-08", 9))]);
  for (const order of [tied, [...tied].reverse()]) {
    routes.set(instances("dl"), [...order, ...newer.map(day => daily(day, day))]);
    expect((await read()).map(row => row.processingDate)).toEqual([...newer].reverse());
  }
});

test.each(["incomplete", "duplicate ID", "duplicate file", "empty", "bad checksum", "partial HTTP", "bad gzip", "missing list"])(
  "a delivery with %s cannot replace its complete neighbor", async issue => {
    const { routes, part, read } = await setup();
    const a = part("a", csv("2026-07-01", 2)), b = part("b2", csv("2026-07-01", 5));
    const set = (...items: typeof a[]) => routes.set(segments("new"), items);
    if (issue === "empty") set();
    if (issue === "duplicate ID") set(a, { ...b, id: a.id });
    if (issue === "duplicate file") set(a, part("other", csv("2026-07-01", 2)));
    if (issue === "incomplete") set(a, part("fail", csv("2026-07-01", 5), 503));
    if (issue === "bad checksum") set({ ...a, attributes: { ...a.attributes, checksum: "0".repeat(32) } });
    if (issue === "partial HTTP") set(part("short", csv("2026-07-01", 2), 206));
    if (issue === "bad gzip") set(part("broken", Buffer.from("not gzip")));
    if (issue === "missing list") routes.delete(segments("new"));
    expect(await read()).toEqual([{ report: dl, processingDate: "2026-06-29", segments: [csv("2026-06-29", 4)] }]);
  });

test("a failed Discovery listing preserves downloads without logging Apple response bodies", async () => {
  const { routes, read, warn } = await setup();
  routes.delete(instances("eng"));
  expect((await read()).map(g => g.report)).toEqual([dl, dl]);
  expect(warn).toHaveBeenCalled();
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private response");
});

test("a total segment outage fails the sync, while publication lag has no data", async () => {
  const { routes, read } = await setup();
  routes.delete(segments("new"));
  routes.delete(segments("old"));
  await expect(read()).rejects.toThrow(/analytics instances failed/);
  routes.set(instances("dl"), []);
  expect(await read()).toEqual([]);
});

test("createOngoingRequest POSTs an ONGOING request and returns the new id", async () => {
  vi.resetModules();
  vi.doMock("@/lib/asc/jwt", () => ({ signAscToken: () => "tok" }));
  vi.doMock("@/lib/asc/client", () => ({ ascGetJson: vi.fn(), ascGetAllPages: vi.fn() }));
  const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: { id: "newreq" } }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const { createOngoingRequest } = await import("@/lib/sources/asc-live");
  const r = await createOngoingRequest({ keyId: "k", issuerId: "i", privateKey: "p" } as any, "app9");
  expect(r).toEqual({ id: "newreq" });
  const [url, opts] = fetchMock.mock.calls[0] as [string, any];
  expect(url).toBe("https://api.appstoreconnect.apple.com/v1/analyticsReportRequests");
  expect(opts.method).toBe("POST");
  expect(opts.headers.Authorization).toBe("Bearer tok");
  const body = JSON.parse(opts.body);
  expect(body.data.attributes.accessType).toBe("ONGOING");
  expect(body.data.relationships.app.data.id).toBe("app9");
});

test("createOngoingRequest throws on non-ok", async () => {
  vi.resetModules();
  vi.doMock("@/lib/asc/jwt", () => ({ signAscToken: () => "tok" }));
  vi.doMock("@/lib/asc/client", () => ({ ascGetJson: vi.fn(), ascGetAllPages: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 409 })));
  const { createOngoingRequest } = await import("@/lib/sources/asc-live");
  await expect(
    createOngoingRequest({ keyId: "k", issuerId: "i", privateKey: "p" } as any, "a"),
  ).rejects.toThrow("create report request 409");
});
