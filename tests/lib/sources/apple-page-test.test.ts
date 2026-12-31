import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchApplePageTest } from "@/lib/sources/apple-page-test";

vi.mock("@/lib/asc/jwt", () => ({ signAscToken: () => "unused" }));

const key = { keyId: "", issuerId: "", privateKey: "" };
const path = "/v1/apps/123/appStoreVersionExperimentsV2";
const checkedAt = "2026-03-29T01:00:00.000Z";
const attrs = {
  name: "First screen", platform: "IOS", state: "APPROVED", trafficProportion: 50,
  startDate: "2026-03-29T03:00:00+02:00", endDate: "2026-04-04T10:00:00+02:00",
};
const row = (changes = {}, id = "test-a") => ({
  type: "appStoreVersionExperiments", id, attributes: { ...attrs, ...changes },
});
const past = row({ state: "STOPPED", startDate: "2026-03-14T01:00:00Z", endDate: "2026-03-20T01:00:00Z" }, "past");
const page = (data: unknown[], total = data.length, next?: string) =>
  ({ data, meta: { paging: { total } }, links: { next } });
const request = vi.fn();
const read = (rows: unknown[], countFrom?: string) => {
  request.mockResolvedValueOnce(Response.json(page(rows)));
  return fetchApplePageTest(key, "123", countFrom);
};

describe("Apple product page test status", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", request.mockReset());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(checkedAt));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses the complete scoped iOS snapshot and reports only the approved window at its inclusive start", async () => {
    request.mockResolvedValueOnce(Response.json(page([past], 3, path + "?cursor=next")))
      .mockResolvedValueOnce(Response.json(page([row({ platform: "MAC_OS" }, "other"), row()], 3)));
    expect(await fetchApplePageTest(key, "123")).toEqual({
      checkedAt, test: {
        name: "First screen", state: "APPROVED", trafficProportion: 50, running: true,
        startDate: checkedAt, endDate: "2026-04-04T08:00:00.000Z",
      },
    });
    const first = new URL(request.mock.calls[0][0]);
    expect(first.pathname).toBe(path);
    expect(first.searchParams.get("fields[appStoreVersionExperiments]")).toBe("name,platform,state,startDate,endDate,trafficProportion");
    expect(first.searchParams.get("limit")).toBe("200");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("distinguishes an empty iOS snapshot from missing or incomplete data", async () => {
    expect(await read([])).toEqual({ checkedAt, test: null });
    expect(await read([row({ platform: "VISION_OS" })])).toEqual({ checkedAt, test: null });
    for (const reply of [{ data: [] }, page([row()], 2), page([row()], 2, "/v1/apps/456/appStoreVersionExperimentsV2")]) {
      request.mockResolvedValueOnce(Response.json(reply));
      expect(await fetchApplePageTest(key, "123")).toBeNull();
    }
    expect(request).toHaveBeenCalledTimes(5);
  });

  it.each([
    { startDate: null }, { endDate: null }, { startDate: undefined, endDate: undefined },
    { startDate: "2026-03-29T01:00:01Z" }, { startDate: "2026-03-20T01:00:00Z", endDate: checkedAt },
  ])("does not infer traffic from approval outside a confirmed window %o", async changes => {
    expect((await read([row(changes)]))?.test).toMatchObject({ running: false, state: "APPROVED" });
  });

  it.each(["PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW", "WAITING_FOR_REVIEW", "IN_REVIEW", "ACCEPTED", "REJECTED"])(
    "preserves %s without inventing dates", async state => {
      const expected = { state, running: false, startDate: null, endDate: null, trafficProportion: 100 };
      expect((await read([row({ state, startDate: null, endDate: null, trafficProportion: 100 }), past]))?.test).toMatchObject(expected);
    },
  );

  it("selects the most recent ended test independent of page order and keeps stopped distinct from completed", async () => {
    const ended = row({ state: "COMPLETED", startDate: "2026-03-21T00:00:00Z", endDate: checkedAt });
    expect((await read([past]))?.test).toMatchObject({ state: "STOPPED", running: false });
    for (const rows of [[ended, past], [past, ended]]) {
      expect((await read(rows))?.test).toMatchObject({ state: "COMPLETED", running: false });
    }
  });

  it("rejects overlapping test windows regardless of the order of historical results", async () => {
    const overlap = row({ state: "COMPLETED", startDate: "2026-03-19T23:59:59Z", endDate: "2026-03-24T00:00:00Z" });
    for (const rows of [[overlap, past], [past, overlap], [past, row({ startDate: "2026-03-19T23:59:59Z" })]]) {
      expect(await read(rows)).toBeNull();
    }
  });

  it("rejects conflicting identities, affiliations and simultaneous candidates", async () => {
    for (const values of [
      [row(), row()], [row(), row({}, "second")], [past, { ...past, id: "tie" }],
      [{ ...row(), id: "" }], [{ ...row(), type: "apps" }],
      [{ ...row(), relationships: { app: { data: { id: "456", type: "apps" } } } }],
    ]) expect(await read(values)).toBeNull();
  });

  it.each([
    { name: " " }, { platform: "UNKNOWN" }, { state: "QUEUED" },
    { trafficProportion: 101 }, { trafficProportion: -1 }, { trafficProportion: 0.5 }, { trafficProportion: "50" },
    { startDate: "2026-02-29T00:00:00Z" }, { endDate: "2026-04-05" }, { endDate: checkedAt },
    { state: "STOPPED", endDate: null }, { state: "COMPLETED" },
  ])("rejects an incomplete or contradictory test %o", async changes => {
    expect(await read([row(changes)])).toBeNull();
  });

  it("respects ownership and rejects invalid input before requesting data", async () => {
    expect(await fetchApplePageTest(key, "123/other")).toBeNull();
    expect(await fetchApplePageTest(key, "123", "2026-02-29")).toBeNull();
    expect(await fetchApplePageTest(key, "123", "2026-03-30")).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(await read([past], "2026-03-29")).toBeNull();
    expect(await read([row({ startDate: null })], "2026-03-29")).toBeNull();
    // Apple’s local date predates the transfer, even though it is already the 29th in Berlin.
    expect(await read([row({ startDate: "2026-03-28T22:00:00-03:00" })], "2026-03-29")).toBeNull();
    expect((await read([row()], "2026-03-29"))?.test?.running).toBe(true);
  });

  it("does not return an Apple error body or URL", async () => {
    request.mockResolvedValueOnce(new Response("private response", { status: 403 }));
    expect(await fetchApplePageTest(key, "123")).toBeNull();
  });
});
