import { test, expect } from "vitest";
import { keywordOpportunities } from "@/lib/intelligence/keywords";

test("surfaces terms ranked 8-25, best (lowest rank) first", () => {
  const hist = [
    { day: "2026-05-17", term: "a", country: "de", rank: 12 },
    { day: "2026-05-18", term: "a", country: "de", rank: 10 },
    { day: "2026-05-18", term: "b", country: "de", rank: 40 },
    { day: "2026-05-18", term: "c", country: "de", rank: 9 },
  ];
  const o = keywordOpportunities(hist, "2026-05-18");
  expect(o.map((x) => x.term)).toEqual(["c", "a"]);
  expect(o[0]).toMatchObject({ term: "c", rank: 9, trend: "baseline" });
  expect(o[1]).toMatchObject({ term: "a", rank: 10, trend: "improving" });
});

test("reappearing in results starts a new baseline, even with an older top rank", () => {
  const q = { term: "converter", country: "us" };
  const observations = [
    { ...q, day: "2026-12-31", rank: 12 },
    { ...q, day: "2026-12-29", rank: 4 },
    { ...q, day: "2026-12-30", rank: null },
  ];
  expect(keywordOpportunities(observations, "2026-12-31")[0].trend).toBe("baseline");
});

test("does not claim movement without two valid positions", () => {
  const q = { term: "converter", country: "us" };
  const today = { ...q, day: "2026-12-31", rank: 12 };
  for (const previous of [{ rank: 0 }, { rank: 201 }, { rank: 12.5 }, { rank: 77, returned: 50 }]) {
    expect(keywordOpportunities([today, { ...q, day: "2026-12-30", ...previous }], today.day)[0].trend).toBe("baseline");
  }
  expect(keywordOpportunities([{ ...today, rank: 11.5 }], today.day)).toEqual([]);
  expect(keywordOpportunities([{ ...today, returned: 3 }], today.day)).toEqual([]);
});

test("records both observed dates across a gap without claiming a day-to-day change", () => {
  const q = { term: "converter", country: "us" };
  const observations = [
    { ...q, day: "2027-01-01", rank: 12 },
    { ...q, day: "2026-12-30", rank: 18 },
    { ...q, day: "2026-12-31", rank: 2, country: "ca" },
  ];
  expect(keywordOpportunities(observations, "2027-01-01")[0]).toMatchObject({
    trend: "improving", day: "2027-01-01", previous: { day: "2026-12-30", rank: 18 },
  });
});

test("ignores an impossible Berlin observation day or invalid stored list depth", () => {
  const current = { day: "2027-01-01", term: "converter", country: "us", rank: 12 };
  const before = { ...current, day: "2026-12-31", rank: 4 };
  const badTimes = [{ checkedAt: "2026-12-31T23:01:00.000Z" }, { checkedAt: "invalid" }];
  for (const invalid of [...badTimes, { returned: null }, { day: "2026-11-31" }]) {
    const previous = JSON.parse(JSON.stringify({ ...before, ...invalid }));
    expect(keywordOpportunities([previous, current], current.day)[0].trend).toBe("baseline");
  }
  expect(keywordOpportunities([{ ...current, checkedAt: "invalid" }], current.day)).toEqual([]);
  expect(keywordOpportunities([before, { ...current, checkedAt: "2026-12-31T23:01:00.000Z" }], current.day)[0].trend)
    .toBe("declining");
});
