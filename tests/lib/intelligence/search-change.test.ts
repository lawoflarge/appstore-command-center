import { expect, test } from "vitest";
import { searchChange } from "@/lib/intelligence/search-change";
import type { SearchMarkets } from "@/lib/intelligence/search-markets";

test("only volume changes when impressions scale with fixed country shares and rates", () => {
  expect(searchChange([
    { country: "US", impressions: [40, 20], views: [12, 6] },
    { country: "DE", impressions: [60, 30], views: [6, 3] },
  ], "views")).toEqual({
    before: 18, after: 9, volume: -9, mix: 0, rate: 0, unmatched: 0, comparable: 2,
  });
});

test("the aggregate rate can fall while both countries improve", () => {
  expect(searchChange([
    { country: "US", impressions: [90, 10], views: [54, 7] },
    { country: "DE", impressions: [10, 90], views: [1, 18] },
  ], "views")).toEqual({
    before: 55, after: 25, volume: 0, mix: -40, rate: 10, unmatched: 0, comparable: 2,
  });
});

test("downloads with zero impressions in either week stay in the totals and unmatched change", () => {
  expect(searchChange([
    { country: "US", impressions: [10, 15], views: [0, 0], downloads: [1, 2] },
    { country: "JP", impressions: [0, 5], views: [0, 0], downloads: [1, 4] },
    { country: "DE", impressions: [4, 0], views: [0, 0], downloads: [4, 0] },
    { country: "BR", impressions: [0, 0], views: [0, 0], downloads: [3, 1] },
  ], "downloads")).toEqual({
    before: 9, after: 7, volume: 0.5, mix: 0, rate: 0.5, unmatched: -3, comparable: 1,
  });
});

test("a missing download pair anywhere blocks downloads while reported zeros remain valid", () => {
  const rows: SearchMarkets["rows"] = [
    { country: "US", impressions: [10, 5], views: [0, 0], downloads: [0, 0] },
    { country: "DE", impressions: [0, 5], views: [0, 0] },
  ];
  expect(searchChange(rows, "downloads")).toBeUndefined();
  const zero = { before: 0, after: 0, volume: 0, mix: 0, rate: 0, unmatched: 0, comparable: 1 };
  expect(searchChange(rows, "views")).toEqual(zero);
  rows[1].downloads = [0, 0];
  expect(searchChange(rows, "downloads")).toEqual(zero);
});

test("a comparison requires at least one country with impressions in both weeks", () => {
  expect(searchChange([], "views")).toBeUndefined();
  expect(searchChange([
    { country: "US", impressions: [10, 0], views: [3, 0] },
    { country: "DE", impressions: [0, 12], views: [0, 4] },
  ], "views")).toBeUndefined();
});
