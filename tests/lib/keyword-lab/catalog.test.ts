import { afterEach, expect, test, vi } from "vitest";

const response = (ids: number[], resultCount = ids.length) =>
  Response.json({ resultCount, results: ids.map(trackId => ({ trackId, trackName: "Example" })) });

afterEach(() => {
  vi.resetModules();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a repeated app cannot displace a rank or poison the next catalog check", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-01T10:00:00Z"));
  const request = vi.fn()
    .mockResolvedValueOnce(response([11, 22, 33]))
    .mockResolvedValueOnce(response([11, 11, 22]))
    .mockResolvedValueOnce(response([11, 33, 22]));
  vi.stubGlobal("fetch", request);
  const { search } = await import("@/lib/keyword-lab/apple");
  const check = () => search("33", "US", "camera check");
  expect((await check()).rank).toBe(3);
  vi.setSystemTime(new Date("2027-01-01T11:00:01Z"));
  await expect(check()).rejects.toThrow();
  vi.setSystemTime(new Date("2027-01-01T11:00:05Z"));
  expect((await check()).rank).toBe(2);
  expect((await check()).rank).toBe(2);
  expect(request).toHaveBeenCalledTimes(3);
});

test("catalog integrity covers positions below the preview and allows a genuine empty list", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
  const request = vi.fn()
    .mockResolvedValueOnce(response([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 11, 12]))
    .mockResolvedValueOnce(response([1, 2], 3))
    .mockResolvedValueOnce(response([]));
  vi.stubGlobal("fetch", request);
  const { search } = await import("@/lib/keyword-lab/apple");
  const check = () => search("12", "DE", "night exposure", true);
  await expect(check()).rejects.toThrow();
  vi.setSystemTime(new Date("2027-01-02T10:00:04Z"));
  await expect(check()).rejects.toThrow();
  vi.setSystemTime(new Date("2027-01-02T10:00:08Z"));
  expect(await check()).toMatchObject({ returned: 0, top: [], rank: null });
  expect(request).toHaveBeenCalledTimes(3);
});
