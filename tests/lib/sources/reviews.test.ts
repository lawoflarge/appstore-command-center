import { test, expect } from "vitest";
import raw from "../../fixtures/asc-reviews.json";
import { mapReviews, mergeReviews } from "@/lib/sources/reviews";

test("mapReviews normalizes + responded flag", () => {
  const r = mapReviews(raw as any);
  expect(r[0]).toEqual({ id: "r1", rating: 5, title: "Great", body: "Love it", reviewer: "Max", territory: "DEU", createdDate: "2026-05-18T10:00:00Z", responded: false });
  expect(r[1].responded).toBe(true);
});

test("mergeReviews dedupes by id keeping newest mapping", () => {
  const a = [{ id: "r1", rating: 5, title: "", body: "", reviewer: "", territory: "", createdDate: "2026-05-18T10:00:00Z", responded: false }];
  const b = [{ id: "r1", rating: 5, title: "", body: "", reviewer: "", territory: "", createdDate: "2026-05-18T10:00:00Z", responded: true }];
  expect(mergeReviews(a, b)).toHaveLength(1);
  expect(mergeReviews(a, b)[0].responded).toBe(true);
});

test("a full snapshot archives missing reviews without losing them, and relists a returning review", () => {
  const [a, b] = mapReviews(raw);
  const next = mergeReviews([a, b], [b]);
  expect(next).toEqual([{ ...a, archived: true }, b]);
  expect(mergeReviews(next, [a, b])).toEqual([a, b]);
  expect(a).not.toHaveProperty("archived");
});

test("incomplete or duplicate rows cannot be treated as a full snapshot", () => {
  for (const corrupt of [
    [...raw, raw[0]], [{ ...raw[0], relationships: {} }],
    [{ ...raw[1], attributes: { ...raw[1].attributes, rating: 6 } }],
    [{ ...raw[1], attributes: { ...raw[1].attributes, createdDate: "bad" } }],
    [{ ...raw[1], attributes: { ...raw[1].attributes, createdDate: "July 1, 2025" } }],
    [{ ...raw[1], attributes: { ...raw[1].attributes, createdDate: "2026-02-31T12:00:00+02:00" } }],
  ]) expect(() => mapReviews(corrupt)).toThrow(/review/i);
});
