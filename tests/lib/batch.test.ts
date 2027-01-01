import { test, expect } from "vitest";
import { chunk, selectOldestBatch, selectRoundRobinBatch, syncCoverage, syncFailures } from "@/lib/batch";
import type { RunStatus } from "@/lib/store/paths";

const current = { at: "2026-12-16T01:00:00Z", ok: true };
const older = { at: "2026-12-12T23:50:00Z", ok: true };

test("scheduled batches ignore portfolio-wide intelligence and fill all slots after a missed run", () => {
  const marks = {
    a: { analytics: current },
    b: { analytics: older, intelligence: current },
    c: { analytics: { ...current, ok: false } },
    d: { intelligence: current },
    e: { analytics: { ...current, at: "unknown" } },
    retired: { analytics: older },
  };
  const ids = ["e", "c", "b", "d", "a", "f"];
  expect(selectOldestBatch(ids, 4, marks)).toEqual(["d", "e", "f", "b"]);
  expect(ids).toEqual(["e", "c", "b", "d", "a", "f"]);
  expect(selectOldestBatch([], 4, {})).toEqual([]);
});

test("a fixed cadence or a repeated failure cannot starve an app", () => {
  const ids = Array.from({ length: 41 }, (_, i) => String(i));
  const perApp: RunStatus["perApp"] = {};
  for (let run = 0; run < 11; run++) {
    const batch = selectOldestBatch(ids, 4, perApp);
    expect(batch).toHaveLength(4);
    for (const id of batch) {
      perApp[id] = { analytics: { ok: id !== "0", at: new Date(1_790_000_000_000 + run * 86_400_000).toISOString() } };
    }
  }
  expect(Object.keys(perApp).sort()).toEqual([...ids].sort());
});

test("coverage counts only successful, recent analytics and reports failed app counts separately", () => {
  const marks = {
    a: { analytics: current, reviews: { ...current, ok: false } },
    b: { analytics: older, intelligence: current },
    c: { analytics: { ...current, ok: false }, reviews: { ...current, ok: false } },
    hidden: { analytics: { ...current, ok: false } },
  };
  expect(syncCoverage(["a", "b", "c", "d"], marks, Date.parse("2026-12-16T01:30:00Z")))
    .toEqual({ recent: 1, failed: 2 });
});

test("chunk splits into bounded slices, last one short", () => {
  expect(chunk([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4)).toEqual([[1, 2, 3, 4], [5, 6, 7, 8], [9, 10]]);
});

test("limits diagnostic labels to known sources and never exposes provider errors", () => {
  const limited = { ...current, ok: false, error: "ASC 429 private provider response" };
  const other = { ...older, ok: false, error: "private details 429" };
  const marks = {
    a: { analytics: current, reviews: limited, ratings: other },
    b: { analytics: older },
    c: { "private source": other },
    hidden: { analytics: limited },
  };
  expect(syncFailures(["a", "b", "c", "missing"], marks)).toEqual([
    { id: "a", sources: ["Reviews (Apple rate limit)", "Ratings"] },
    { id: "c", sources: ["Other"] },
  ]);
});

test("chunk handles empty + degenerate size", () => {
  expect(chunk([], 4)).toEqual([]);
  expect(chunk([1, 2], 0)).toEqual([[1, 2]]); // size<=0 never loops forever — one slice
});

test("selectRoundRobinBatch sweeps every app across consecutive runs, stable order", () => {
  const ids = ["c", "a", "b", "d", "e"]; // unsorted on purpose
  // sorted: a b c d e ; batchSize 2 → 3 batches
  expect(selectRoundRobinBatch(ids, 2, 0)).toEqual(["a", "b"]);
  expect(selectRoundRobinBatch(ids, 2, 1)).toEqual(["c", "d"]);
  expect(selectRoundRobinBatch(ids, 2, 2)).toEqual(["e"]);
  // union of one full cycle covers the whole portfolio
  const cycle = [0, 1, 2].flatMap((i) => selectRoundRobinBatch(ids, 2, i));
  expect([...cycle].sort()).toEqual(["a", "b", "c", "d", "e"]);
});

test("selectRoundRobinBatch wraps and tolerates negative / fractional runIndex", () => {
  const ids = ["a", "b", "c", "d", "e"];
  expect(selectRoundRobinBatch(ids, 2, 3)).toEqual(["a", "b"]); // 3 % 3 = 0
  expect(selectRoundRobinBatch(ids, 2, -1)).toEqual(["e"]);     // ((-1 % 3)+3)%3 = 2
  expect(selectRoundRobinBatch(ids, 2, 1.9)).toEqual(["c", "d"]); // trunc → 1
});

test("selectRoundRobinBatch is empty for empty input or zero batch", () => {
  expect(selectRoundRobinBatch([], 5, 0)).toEqual([]);
  expect(selectRoundRobinBatch(["a"], 0, 0)).toEqual([]);
});

test("uses a successful check time, never a day label, invalid date or future timestamp", () => {
  const values = [
    "2027-02-28T12:00:00.000Z", "2027-03-01T13:00:00+01:00",
    "2027-03-01T12:00:00.001Z", "2027-03-01", "2027-03-01T11:00:00",
    "2027-02-29T11:00:00Z", "2027-02-28T11:59:59.999Z", "bad",
  ];
  const marks = Object.fromEntries(values.map(at => [at, { analytics: { at, ok: true } }]));
  expect(syncCoverage(values, marks, Date.parse("2027-03-01T12:00:00Z"))).toEqual({ recent: 2, failed: 0 });
});
