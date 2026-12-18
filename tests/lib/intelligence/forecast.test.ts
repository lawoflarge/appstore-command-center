import { test, expect } from "vitest";
import { forecastMonth } from "@/lib/intelligence/forecast";

test("a transfer resets the projection window without changing the report day", () => {
  const series = [
    { day: "2026-07-15", value: 500 },
    { day: "2026-07-16", value: 10 },
    { day: "2026-07-17", value: 10 },
    { day: "2026-07-18", value: 50 },
  ];
  expect(forecastMonth(series, "2026-07-17", "2026-07-16")).toMatchObject({
    soFar: 20, projected: 160, reportedThrough: "2026-07-17", reportedDays: 2, eligibleDays: 2,
  });
  expect(forecastMonth(series, "2026-07-17", "2026-07-18")).toMatchObject({
    soFar: 0, projected: 0, reportedThrough: null, reportedDays: 0, eligibleDays: 0,
  });
});

test("projects month total from run-rate", () => {
  // 10 days, 10/day → as of 2026-05-10, May has 31 days → ~310
  const series = Array.from({ length: 10 }, (_, i) => ({ day: `2026-05-${String(i + 1).padStart(2, "0")}`, value: 10 }));
  const f = forecastMonth(series, "2026-05-10");
  expect(f.projected).toBeCloseTo(310, 0);
  expect(f.soFar).toBe(100);
  expect(f.band.low).toBeLessThanOrEqual(f.projected);
  expect(f.band.high).toBeGreaterThanOrEqual(f.projected);
});
