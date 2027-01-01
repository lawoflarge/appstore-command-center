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

function checked(term: string, country: string, from: number | null, to: number | null, depth = 22) {
  return [
    point(term, "2026-12-26T14:00Z", from, depth, country),
    point(term, "2026-12-29T14:00Z", to, depth, country),
  ];
}

test("exact phrases count only the normalized query across selected stores before paging", () => {
  const report = pairs([
    ...checked("cut list", "US", 43, 32, 60),
    ...checked("ＣＵＴ   List", "GB", 4, 17),
    ...checked("plywood cut list", "US", 18, 9),
    ...checked("panel", "US", 5, 6),
  ]);
  const term = " CuT  list ";
  const contains = positionPage(report, "US", 0, 1, { term });
  expect(contains.total).toBe(2);
  expect(contains.topTen.fullLists?.entries).toBe(1);
  const exact = { term, exact: true };
  const page = positionPage(report, undefined, 1, 1, exact);
  expect(page.total).toBe(2);
  expect(page.counts).toEqual({ down: 1, up: 1 });
  expect(page.topTen.fullLists).toEqual({ pairs: 2, before: 1, after: 0, entries: 0, exits: 1 });
  expect(page.rows.map((r) => r.term)).toEqual(["cut list"]);
  const scoped = positionPage(report, "US", 0, 1, exact);
  expect(scoped.topTen.fullLists).toEqual({ pairs: 1, before: 0, after: 0, entries: 0, exits: 0 });
  expect(positionPage(report, "US", 0, 1, { term: "cut", exact: true }).topTen.observed).toBeNull();
});

test("top ten counts keep short observed lists separate and include absence from both lists", () => {
  const report = pairs([
    ...checked("one", "GB", null, 2, 4),
    ...checked("two", "GB", 11, 10),
    ...checked("three", "GB", 10, 11),
    ...checked("four", "GB", 10, 10, 10),
    ...checked("five", "GB", null, null),
    ...checked("six", "GB", 22, 14),
    ...checked("seven", "GB", null, null, 0),
    point("eight", "2026-12-29T14:00Z", 1),
    point("nine", "2026-12-26T14:00Z", null, 3),
    point("nine", "2026-12-29T14:00Z", 4, 20),
    point("ten", "2026-12-26T14:00Z", 14, 30),
    point("ten", "2026-12-29T14:00Z", null, 11),
  ]);
  const { topTen } = positionPage(report, undefined, 0, 1);
  expect(topTen.observed).toEqual({ pairs: 6, before: 2, after: 3, entries: 2, exits: 1 });
  expect(topTen.fullLists).toEqual({ pairs: 5, before: 2, after: 2, entries: 1, exits: 1 });
  expect(topTen.largestRepeatedLoss).toBeNull();
});

test("top ten evidence is unavailable if no pairs qualify and zero when both lists omit the app", () => {
  const report = pairs([...checked("tiny", "JP", null, null, 4), ...checked("empty", "US", null, null, 0)]);
  const none = { observed: null, fullLists: null, largestRepeatedLoss: null };
  expect(positionPage(report, "US", 0, 1).topTen).toEqual(none);
  expect(positionPage(report, "DE", 0, 1).topTen).toEqual(none);
  expect(positionPage(report, "JP", 0, 1).topTen).toEqual({
    ...none, observed: { pairs: 1, before: 0, after: 0, entries: 0, exits: 0 },
  });
});

test("repeated phrases use full lists, fold spelling, include gains and respect country before pagination", () => {
  const report = pairs([
    ...checked("saw guide", "US", 7, null),
    ...checked("SAW   GUIDE", "GB", 3, 15),
    ...checked("Saw Guide", "FR", 12, 4),
    ...checked("saw guide", "IT", 4, null, 6),
    ...checked("saw", "GB", 1, null),
    ...checked("saw", "US", 18, 7),
    ...checked("one time", "GB", 3, null),
  ]);
  const first = positionPage(report, undefined, 0, 2);
  const last = positionPage(report, undefined, 7, 2);
  expect(last.rows).toHaveLength(0);
  expect(first.topTen).toEqual(last.topTen);
  expect(first.topTen.largestRepeatedLoss).toMatchObject({ pairs: 3, entries: 1, exits: 2, before: 2, after: 1 });
  expect(first.topTen.largestRepeatedLoss?.term.toLowerCase().replace(/\s+/g, " ")).toBe("saw guide");
  const scoped = positionPage(report, "GB", 0, 1);
  expect(scoped.topTen.fullLists).toEqual({ pairs: 3, before: 3, after: 0, entries: 0, exits: 3 });
  expect(scoped.topTen.largestRepeatedLoss).toBeNull();
});

test("a repeated term without a net loss is not reported as a declining phrase", () => {
  const report = pairs([...checked("panel", "GB", 7, 17), ...checked("panel", "US", 15, 1)]);
  expect(positionPage(report, undefined, 0, 5).topTen.largestRepeatedLoss).toBeNull();
});

function triple(term: string, ranks: (number | null)[], country = "GB") {
  return ranks.map((rank, i) => point(term, "2026-12-" + [26, 28, 29, 30][i] + "T12:00Z", rank, 45, country));
}

test("rechecks use the two most recent post-release UTC dates for the same query and market", () => {
  const report = pairs([
    ...triple("Panel", [10, 4, 11, null]), ...triple("panel", [9, null, 2], "IE"),
    ...triple("panel saw", [12, 9, 10]), ...triple("rip", [null, 8, 11]),
    ...triple("stock", [11, null, 10]), ...triple("shelf", [3, 5, null]),
    ...triple("rails", [6, 8, 7]), ...triple("bar", [null, 12, 11]),
    ...triple("single", [2, null]), ...triple("other", [15, 5]),
    point("PANEL", "2026-12-30T00:01Z", 5),
    point("panel", "2027-01-01T04:22Z", 4),
  ].reverse());
  expect(positionPage(report, undefined, 0, 1).rechecks).toEqual({
    compared: 8, stayedOut: 1, backIn: 1, stayedIn: 1, backOut: 1,
    freshEntry: 1, freshExit: 1, held: 1, alwaysOutside: 1, unconfirmed: 2,
  });
  const result = positionPage(report, undefined, 1, 1, { term: "PANEL", exact: true });
  expect(result.rows).toHaveLength(1);
  expect(result.rechecks).toMatchObject({ compared: 2, stayedOut: 1, backIn: 1, stayedIn: 0 });
  const gb = positionPage(report, "GB", 0, 1, { term: "Panel", exact: true });
  expect(gb.rechecks).toMatchObject({ compared: 1, stayedOut: 1, backIn: 0 });
  expect(gb.rows[0]).toMatchObject({
    recheck: "stayedOut", previousAfter: { rank: 11, checkedAt: "2026-12-29T12:00:00.000Z" },
    after: { rank: null, observedDays: 3 },
  });
});

test("launch dates, same-day repeats, conflicts and shallow checks cannot confirm a move", () => {
  const report = pairs([
    ...triple("repeat", [1, 15]), point("repeat", "2026-12-27T23:59Z", 12),
    point("repeat", "2026-12-28T15:40Z", 15),
    ...triple("conflict", [11, 5, 6]), point("conflict", "2026-12-28T12:00Z", 4),
    ...triple("shallow", [10, 12]), point("shallow", "2026-12-29T23:58Z", 8, 9),
    point("shallow", "2026-12-30T00:14Z", 15),
    ...triple("empty", [1, 11]), point("empty", "2026-12-29T01:00Z", null, 0),
    ...triple("short", [40, 4]), point("short", "2026-12-29T01:00Z", null, 10),
    point("short", "2026-12-30T01:00Z", 7),
    ...triple("first", [9, 11, 12]).slice(1),
  ]);
  expect(report.rows.find((row) => row.term === "empty")?.recheck).toBe("unconfirmed");
  expect(report.rows.find((row) => row.term === "first")?.recheck).toBeNull();
  expect(positionPage(report, undefined, 0, 10).rechecks).toMatchObject({ compared: 0, unconfirmed: 5 });
  expect(report.rows.find((row) => row.term === "shallow")?.previousAfter?.returned).toBe(9);
});

function lineup(day: number, ids: number[], country = "GB", query = "pulse check") {
  const rank = ids.indexOf(42) + 1 || 15;
  return { ...point(query, "2026-12-" + day + "T18:00Z", rank, 20, country),
    top: ids.map(id => ({ id: String(id), name: "App " + id, extra: "omit" })) };
}
const original = [1, 2, 3, 4, 5, 6, 7, 42, 8, 9];
const nextTen = [1, 2, 3, 4, 5, 6, 7, 12, 8, 10];
function movement(country = "GB", query = "pulse check") {
  return [
    lineup(26, original, country, query),
    lineup(28, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], country, query),
    lineup(30, nextTen, country, query),
  ];
}
const peers = (history: Points) => comparePositions(history, period, clock, "42");

test("compares the other nine by ID and separates repeat entrants from latest-only results", () => {
  const report = peers(movement());
  expect(report.rows[0]).toMatchObject({ recheck: "stayedOut", competition: {
    original: 9, retained: 8, rechecked: true, entrants: [
      { id: "12", name: "App 12", rank: 8, priorRank: null },
      { id: "10", name: "App 10", rank: 10, priorRank: 10 },
    ],
  } });
  expect(JSON.stringify(report)).not.toMatch(/omit|App 9"|App 42"/);
  expect(positionPage(report, undefined, 0, 1).competition).toMatchObject({
    compared: 1, rechecked: 1, sustainedExits: 1, soleExit: 0, oneOtherExit: 1, repeatedEntrant: null,
  });
});

test("reordering, renamed apps and the owner reentering cannot create new competitors", () => {
  const [before] = movement();
  const after = lineup(30, [...original].reverse());
  after.top[0].name = "Different title";
  expect(peers([before, after]).rows[0].competition).toEqual({ original: 9, retained: 9, rechecked: false, entrants: [] });
  expect(peers([lineup(26, nextTen), after]).rows[0].competition).toMatchObject({
    original: 10, retained: 8, entrants: [{ id: "9", name: "Different title", rank: 1, priorRank: null }],
  });
});

test("uses the winning UTC check only and withholds conflicted identities without suppressing valid ranks", () => {
  const [b, p, a] = movement();
  const different = lineup(30, [...nextTen].reverse());
  for (const row of [[a, different], [different, a], [different, a, different]]) {
    const report = peers([b, p, ...row]);
    expect(report.conflicts).toBe(0);
    expect(report.rows[0]).toMatchObject({ recheck: "stayedOut", competition: null });
  }
  const newer = { ...a, checkedAt: "2026-12-30T19:00:00.000Z" };
  expect(peers([b, p, a, different, newer]).rows[0].competition?.retained).toBe(8);
  const recent = point(a.term, "2026-12-30T19:00Z", 15, 20);
  expect(peers([b, p, a, recent]).rows[0].competition).toBeNull();
  const result = peers([b, { ...p, top: [] }, a]).rows[0];
  expect(result.competition).toMatchObject({ retained: 8, rechecked: false });
  expect(result.competition?.entrants.every(e => e.priorRank === null)).toBe(true);
});

test("requires ten unique validated IDs consistent with the owner and rank observation", () => {
  const [b, p, a] = movement();
  const bad = [
    { ...a, top: a.top.slice(1) }, { ...a, top: [...a.top, a.top[0]] },
    { ...a, top: [a.top[1], ...a.top.slice(1)] }, { ...a, returned: 9, rank: null },
    { ...a, rank: 1 }, { ...a, top: b.top }, { ...a, source: "catalog-position" as const },
    { ...a, top: [{ ...a.top[0], id: "1?x=y" }, ...a.top.slice(1)] },
    { ...a, top: [{ ...a.top[0], name: "test\u202Etitle" }, ...a.top.slice(1)] },
    { ...a, top: [{ ...a.top[0], name: "title\ninvalid" }, ...a.top.slice(1)] },
  ];
  for (const later of bad) expect(peers([b, p, later]).rows[0].competition).toBeNull();
  expect(peers([{ ...b, rank: 7 }, p, a]).rows[0].competition).toBeNull();
  expect(pairs(movement()).rows[0].competition).toBeNull();
});

test("counts the same entrant on the same phrase across distinct stores before pagination", () => {
  const same = movement("DE", "Pulse    Check");
  same[2].top[9].name = "Localized name";
  const unchanged = [lineup(26, original, "FR"), lineup(28, original, "FR"), lineup(30, original, "FR")];
  const other = movement("GB", "unrelated");
  const withoutPrior = movement("IT").filter((_, i) => i !== 1);
  const report = peers([...movement(), ...same, ...unchanged, ...withoutPrior, ...other]);
  const all = positionPage(report, undefined, 3, 1);
  expect(all.rows).toHaveLength(1);
  expect(all.competition).toMatchObject({ compared: 5, rechecked: 4, sustainedExits: 3, repeatedEntrant: {
    id: "10", markets: 2, eligible: 3, exits: 2, eligibleExits: 2, held: 0, eligibleHeld: 1,
  } });
  expect(positionPage(report, "GB", 0, 1).competition.repeatedEntrant).toBeNull();
  expect(positionPage(report, undefined, 0, 1, { term: "unrelated", exact: true }).competition.compared).toEqual(1);
});

test("counts a sole exit and excludes the owner from every competitor list", () => {
  const report = peers([lineup(26, original), lineup(28, nextTen), lineup(30, [1, 2, 3, 4, 5, 6, 7, 8, 9, 12])]);
  expect(positionPage(report, undefined, 0, 1).competition).toMatchObject({ soleExit: 1, oneOtherExit: 0 });
  expect(report.rows[0].competition?.entrants).toEqual([{ id: "12", name: "App 12", rank: 10, priorRank: 8 }]);
});

test("preserves ID matches for localized titles with direction marks and omits the marks in output", () => {
  const rows = movement();
  rows[2].top[9].name = "\u200e\u200fمؤقت\u061c";
  expect(peers(rows).rows[0].competition?.entrants.at(-1)).toMatchObject({ name: "مؤقت", id: "10" });
  rows[2].top[9].name = "\u200e\u200f";
  expect(peers(rows).rows[0].competition).toBeNull();
});
