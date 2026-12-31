import { expect, test } from "vitest";
import { berlinDay } from "@/lib/dates";
import { comparePositions, positionPage } from "@/lib/keyword-lab/release-positions";
import type { Workspace } from "@/lib/keyword-lab/contract";

const clock = new Date("2026-12-31T12:15:00.000Z");
const period = {
  baseline: "1.1", version: "1.2", release: "2026-12-27", days: 7 as const,
  from: "2026-12-20", through: "2027-01-03", overlap: false,
};
function point(term: string, time: string, rank: number | null, returned = 45, country = "GB") {
  const checkedAt = new Date(time).toISOString();
  return { term, country, checkedAt, day: berlinDay(new Date(time)), rank, returned };
}
type Points = Workspace["history"];
const pairs = (observations: Points) => comparePositions(observations, period, clock);

test("a country selection counts matches before slicing and labels conflicts across the whole report", () => {
  const report = pairs(["one", "two", "three"].map((t, i) => point(t, "2026-12-28T07:22Z", 5, 6, i ? "JP" : "DE")));
  expect(positionPage({ ...report, conflicts: 1 }, "JP", 1, 1)).toMatchObject({
    country: "JP", offset: 1, counts: { missingBefore: 2 }, total: 2, allStorefrontConflicts: 1, rows: [{ country: "JP" }],
  });
  expect(positionPage(report, undefined, 0, 50).total).toBe(3);
  expect(positionPage(report, "JP", 2, 1).rows).toEqual([]);
});

test("rank windows use the actual UTC instant and skip the mixed release date", () => {
  const prior = point("Saw    Grid", "2026-12-26T23:08Z", 9);
  expect(prior.day).toBe(period.release);
  const old = point("saw grid", "2026-12-20T00:00Z", 6);
  const position = pairs([
    { ...prior, source: "catalog-position" }, old,
    point("Saw Grid", "2026-12-27T23:35Z", 1),
    point("saw grid", "2026-12-28T00:00Z", 7, 45, "gb"),
    point("SAW GRID", "2026-12-30T00:30Z", 12),
    point("saw grid", "2026-12-31T12:16Z", 28),
    point("saw grid", "2026-12-30T00:30Z", 8, 45, "US"),
  ]);
  expect(position.open).toBe(true);
  expect(position.rows).toHaveLength(2);
  expect(position.rows[0]).toMatchObject({
    country: "GB", status: "down", change: -3,
    before: { rank: 9, observedDays: 2, checkedAt: prior.checkedAt, source: "catalog-position" },
    after: { rank: 12, observedDays: 2, source: "sample" },
  });
  expect(position.rows[1]).toMatchObject({ country: "US", status: "missingBefore", before: null, change: null });
});

test("distinguish comparable entries and exits from short, empty and missing checks", () => {
  const cases: [string, number | null, number, number | null, number][] = [
    ["left", 23, 55, null, 23], ["shorter", 23, 55, null, 22], ["empty", 23, 55, null, 0],
    ["entered", null, 18, 18, 30], ["shorter", null, 18, 19, 30], ["empty", null, 0, 1, 30],
    ["outside", null, 17, null, 45], ["up", 18, 32, 1, 13], ["same", 11, 12, 11, 134],
  ];
  const sample = cases.flatMap(([, rank, returned, next, count], i) => [
    point("term " + i, "2026-12-26T12:00Z", rank, returned),
    point("term " + i, "2026-12-28T12:00Z", next, count),
  ]);
  const { rows } = pairs([...sample, point("single", "2026-12-21T12:00Z", 4)]);
  expect(rows).toHaveLength(cases.length + 1);
  for (const [i, [status]] of cases.entries()) {
    expect(rows.find((r) => r.term === "term " + i)).toMatchObject({
      status, change: status === "up" ? 17 : status === "same" ? 0 : null,
    });
  }
  expect(rows.find((r) => r.term === "single")).toMatchObject({ status: "missingAfter", after: null });
});

test("ignore invalid, undated and out-of-scope samples. Count one observation per UTC date", () => {
  const s = point("BPM", "2026-12-23T12:40Z", 2);
  const t = point("bpm", "2026-12-23T23:30Z", 1);
  const u = point("BPM", "2026-12-29T04:00Z", 3);
  const history: Points = [
    { ...s, day: "2026-12-24", term: "wrong day" }, { ...s, term: "no time", checkedAt: undefined },
    { ...s, term: "unknown", rank: null, returned: undefined }, { ...s, term: "bad", rank: 0 },
    { ...s, term: "invalid", returned: 201 }, { ...s, term: "outside", rank: 46 },
    { ...s, term: "unknown market", country: "ZZ" },
    point("too early", "2026-12-19T23:55Z", 3), point("too late", "2027-01-04T00:00Z", 3),
    s, t, u, { ...u, rank: 4 }, u,
  ];
  const result = comparePositions(history, period, new Date("2027-01-05T05:30Z"));
  expect(result.open).toBe(false);
  expect(result.conflicts).toBe(1);
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]).toMatchObject({ status: "missingAfter", before: { observedDays: 1, rank: 1 }, after: null });
  expect(pairs(history.slice().reverse()).rows).toEqual(result.rows);
});
