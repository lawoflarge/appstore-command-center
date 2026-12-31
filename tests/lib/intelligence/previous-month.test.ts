import { expect, test } from "vitest";
import { previousMonth } from "@/lib/intelligence/previous-month";

const row = (day: string, downloads: number, bySource = { "App Store search": downloads } as Record<string, number>) =>
  ({ day, downloads, downloadsProcessed: day, bySource });

test("excludes undated zeros, pending days, overlap and late files across the new year", () => {
  const report = previousMonth([
    row("2026-12-30", 0), row("2026-12-05", 4, { "Web referrer": 2, "Unavailable": 2 }),
    row("2026-11-30", 33), row("2027-01-01", 18),
    { ...row("2026-12-29", 0), downloadsProcessed: undefined },
    { ...row("2026-12-31", 1), downloadsProcessed: "2027-01-02" },
    { ...row("2026-12-22", 3), downloadsPending: true },
  ], "2027-01-01");
  expect(report).toEqual({ end: "2026-12-31", through: "2026-12-30", reported: 2, days: 31, downloads: 4,
    sources: { search: 0, browse: 0, app: 0, web: 2, other: 2 } });
});

test("respects the ownership date and leap day and discards ambiguous dates", () => {
  const rows = [row("2028-02-29", 1), row("2028-02-28", 8), row("2028-02-28", 7), row("2028-02-23", 80)];
  expect(previousMonth(rows, "2028-03-04", "2028-02-27")).toMatchObject({
    end: "2028-02-29", through: "2028-02-29", downloads: 1, reported: 1, days: 3,
  });
  expect(previousMonth(rows, "2028-03-04", "2028-03-01")).toBeNull();
});

test("keeps a download count without trusting an inconsistent or identifying source", () => {
  const report = previousMonth([row("2026-12-01", 3, { "App referrer": 1 }), row("2026-12-02", 1, { "Unrecognized": 1 })], "2027-01-10");
  expect(report).toMatchObject({ downloads: 4, sources: null });
  expect(JSON.stringify(report)).not.toContain("Unrecognized");
});
