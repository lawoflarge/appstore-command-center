import { test, expect } from "vitest";
import { ymd, addDays, dayRange, rowsInMonth, monthsBetween, berlinDay, reviewDay, berlinTime } from "@/lib/dates";

test("Berlin rolls over at the correct winter and summer midnights", () => {
  expect(berlinDay(new Date("2026-12-31T22:59:59Z"))).toBe("2026-12-31");
  expect(berlinDay(new Date("2026-12-31T23:00:00Z"))).toBe("2027-01-01");
  expect(berlinDay(new Date("2026-06-30T21:59:59Z"))).toBe("2026-06-30");
  expect(berlinDay(new Date("2026-06-30T22:00:00Z"))).toBe("2026-07-01");
});

test("Berlin skips the missing spring hour and distinguishes both fall hours", () => {
  expect(berlinTime("2026-03-29T00:59:00Z")).toContain("01:59");
  expect(berlinTime("2026-03-29T01:00:00Z")).toContain("03:00");
  const first = berlinTime("2026-10-25T00:30:00Z");
  const second = berlinTime("2026-10-25T01:30:00Z");
  expect(first).toContain("02:30");
  expect(second).toContain("02:30");
  expect(first).not.toBe(second);
  expect(berlinTime("")).toBe("");
});

test("review instants carry a zone while legacy calendar days remain unchanged", () => {
  expect(reviewDay("2026-10-04T22:30:00-07:00")).toBe("2026-10-05");
  expect(reviewDay("2026-08-03T02:05:00+09:00")).toBe("2026-08-02");
  expect(reviewDay("2026-03-30")).toBe("2026-03-30");
});

test("ymd formats a UTC date", () => {
  expect(ymd(new Date("2026-05-19T23:30:00Z"))).toBe("2026-05-19");
});

test("addDays crosses month boundary in UTC", () => {
  expect(addDays("2026-05-31", 1)).toBe("2026-06-01");
  expect(addDays("2026-05-01", -1)).toBe("2026-04-30");
});

test("dayRange is inclusive and ordered", () => {
  expect(dayRange("2026-05-18", "2026-05-20")).toEqual([
    "2026-05-18",
    "2026-05-19",
    "2026-05-20",
  ]);
});

test("monthsBetween returns inclusive ascending YYYY-MM list, capped", () => {
  expect(monthsBetween("2026-05", "2026-06")).toEqual(["2026-05", "2026-06"]);
  expect(monthsBetween("2026-06", "2026-06")).toEqual(["2026-06"]);
  expect(monthsBetween("2025-12", "2026-02")).toEqual(["2025-12", "2026-01", "2026-02"]);
  // a missing/older `from` is capped so we never fan out hundreds of reads
  expect(monthsBetween("2000-01", "2026-02", 3)).toEqual(["2025-12", "2026-01", "2026-02"]);
});

test("rowsInMonth keeps only rows whose day is in the file's month (drops cross-month rows)", () => {
  // Apple's rolling analytics window can spill late-May rows into the June file. When reading a
  // month file, keep only its own month so a day never appears twice across files.
  const rows = [
    { day: "2026-05-31", v: 1 },
    { day: "2026-06-01", v: 2 },
    { day: "2026-06-06", v: 3 },
  ];
  expect(rowsInMonth(rows, "2026-06-01").map((r) => r.day)).toEqual(["2026-06-01", "2026-06-06"]);
  expect(rowsInMonth(rows, "2026-05-01").map((r) => r.day)).toEqual(["2026-05-31"]);
  expect(rowsInMonth([], "2026-06-01")).toEqual([]);
});
