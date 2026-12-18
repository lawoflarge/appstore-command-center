import { test, expect } from "vitest";
import { detectAnomalies, releaseContext } from "@/lib/intelligence/anomaly";

const series = [
  { day: "2026-04-20", value: 100 }, { day: "2026-04-27", value: 100 },
  { day: "2026-05-04", value: 100 }, { day: "2026-05-11", value: 100 },
  { day: "2026-05-18", value: 20 },
];

test("flags a drop and attaches release cause when near a release", () => {
  const a = detectAnomalies({
    appId: "1", metric: "downloads", series, day: "2026-05-18",
    releases: [{ version: "1.2", date: "2026-05-18" }],
  });
  expect(a).not.toBeNull();
  expect(a!.direction).toBe("drop");
  expect(a!.cause).toContain("release");
});

test("no anomaly within normal variation", () => {
  const flat = series.slice(0, 4).concat({ day: "2026-05-18", value: 101 });
  expect(detectAnomalies({ appId: "1", metric: "downloads", series: flat, day: "2026-05-18", releases: [] })).toBeNull();
});

test("a later release never explains a prior drop and the weekday count is visible", () => {
  const base = { appId: "1", metric: "downloads", series, day: "2026-05-18" };
  const future = { date: "2026-05-19", version: "2.0" };
  for (const releases of [[], [future], [{ date: "2026-05-15", version: "1.1" }]]) {
    const row = detectAnomalies({ ...base, releases })!;
    expect(row.nearRelease).toBe(false);
    expect(row.cause).not.toMatch(/no release|likely cause|2\.0/i);
    expect(row.weekdayCount).toBe(4);
  }
  const visible = detectAnomalies({ ...base, releases: [
    future, { date: "2026-05-16", version: "1.8" }, { date: "2026-05-17", version: "1.9" },
  ] })!;
  expect(visible.cause).toContain("1.9");
  expect(visible.nearRelease).toBe(true);
});

test("invalid observations cannot create a release match", () => {
  const dates = [{ version: "3.1", date: "2026-02-29" }, { version: 3, date: "2026-03-01" },
    { date: 1, version: "1.0" }, null] as unknown as { version: string; date: string }[];
  expect(releaseContext("2026-03-01", dates).nearRelease).toBe(false);
});
