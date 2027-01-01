import { afterEach, expect, test, vi } from "vitest";
import { actions } from "@/lib/keyword-lab/contract";
import { preview } from "@/lib/keyword-lab/audit";
import { localePlan, rankedChanges } from "@/lib/keyword-lab/locales";
import {
  bytes,
  fold,
  relevance,
  wordOrigins,
  csv,
  issues,
  latest,
  languages,
  markets,
  optimize,
  plan,
  score,
  type Sample,
} from "@/lib/keyword-lab/engine";
import { compare, mergeSamples, toggle } from "@/lib/keyword-lab/service";
import { collectKeywordRanks } from "@/lib/sources/keywords";

const listing = {
  locale: "en-US",
  name: "Workshop",
  subtitle: "Panel planner",
  keywords: "wood,saw",
  description: "The app calculates waste from sheet sizes.",
};
test("validates the lower and upper App Store name limits for localized proposals", () => {
  for (const name of ["A", " 木 ", "x".repeat(31)]) {
    expect(issues({ ...listing, name })).toEqual(["Use 2–30 characters for the name."]);
  }
  for (const name of ["木材", "x".repeat(30)]) {
    expect(issues({ ...listing, name })).toEqual([]);
  }
});

const top = Array.from({ length: 10 }, (_, i) => ({
  id: String(i),
  name: "Waste Calculator",
  genre: "Utilities",
  price: "Free",
  version: "1",
  ratings: 99,
  stars: 4,
  updated: "2026-01-03",
}));
const s: Sample = {
  term: "waste",
  country: "US",
  day: "2026-01-01",
  checkedAt: "2026-01-01T10:00:00Z",
  rank: 14,
  returned: 120,
  top,
};
afterEach(() => vi.unstubAllGlobals());

test("title rarity measures phrase absence using the actual sample size without estimating demand", () => {
  const partial = { ...s, top: [top[0], { ...top[1], name: "Wood planner" }, { ...top[2], name: "Wasteland" }] };
  expect(score(partial, listing, "en-US")).toMatchObject({ titleRarity: 67, exact: 1, titleCount: 3 });
  expect(score({ ...s, top: [] }, listing, "en-US").titleRarity).toBeNull();
  expect(score(s, listing, "en-US").titleRarity).toBe(0);
  expect(score({ ...s, term: "calculator waste" }, listing, "en-US").titleRarity).toBe(100);
});

test("locale proposals distinguish missing listings, unmeasured terms and sampled absence", () => {
  const version = { id: "v", version: "1", platform: "IOS", state: "READY_FOR_SALE", listings: [listing] };
  const rows = localePlan(
    version,
    {
      samples: [s, { ...s, country: "MX", term: "madera", rank: null }, { ...s, country: "DE", term: "madera" }],
      seeds: [{ country: "US", term: "madera", popularity: 5 }],
    },
    [
      { ...listing, locale: "es-MX", term: "Madera", keywords: "madera,madera" },
      { ...listing, term: "sheet", keywords: "sheet" },
    ],
  );
  expect(rows).toHaveLength(50);
  expect(rows.flatMap((r) => r.countries)).toHaveLength(311);
  const es = rows.find((r) => r.locale === "es-MX")!;
  expect(es.configured).toBe(false);
  expect(es.primary).toContain("MX");
  expect(es.primary).not.toContain("US");
  expect(es.sampledCountries.sort()).toEqual(["MX", "US"]);
  expect(es.proposal).toMatchObject({
    before: null,
    after: 100,
    cleanup: { keywords: "madera" },
    evidence: [{ country: "MX", popularity: null, rank: null, returned: 120 }],
  });
  expect(rows.find((r) => r.locale === "en-US")?.proposal).toMatchObject({ before: 0, after: 100, evidence: [] });
  expect(rows.find((r) => r.locale === "vi")?.keywordBytes).toBeNull();
});

test("locale alternatives keep empty, missing and unranked evidence separate in each supported store", () => {
  const version = { id: "v", version: "1", platform: "IOS", state: "READY_FOR_SALE", listings: [listing] };
  const samples = [
    { ...s, country: "JP", term: "Wood saw" },
    { ...s, country: "US", term: "wood saw", rank: null },
    { ...s, country: "US", term: "sheet", rank: null, returned: 0, top: [] },
    { ...s, country: "DE", term: "sheet" },
    { ...s, country: "US", term: "sheet", day: "2025-12-01", checkedAt: "2025-12-01T10:00:00Z" },
  ];
  const [us] = localePlan(
    version,
    { samples, seeds: [{ country: "JP", term: "wood saw", popularity: 3 }] },
    [{ ...listing, term: "waste", keywords: "sheet,wood", alternatives: ["wood saw", "sheet", "cut list"] }],
  ).filter((r) => r.locale === "en-US");
  expect(us.proposal?.alternatives).toMatchObject([
    {
      term: "wood saw",
      before: 100,
      after: 50,
      evidence: [
        { country: "JP", rank: 14, popularity: 3, result: "ranked" },
        { country: "US", rank: null, popularity: null, result: "outside_sample" },
      ],
    },
    { term: "sheet", before: 0, after: 100, evidence: [{ country: "US", result: "empty", priority: null }] },
    { term: "cut list", evidence: [] },
  ]);
  expect(us.proposal?.reducedCoverage).toEqual([
    { country: "JP", term: "Wood saw", rank: 14, before: 100, after: 50, checkedAt: s.checkedAt, missing: ["saw"], lostCompound: false },
  ]);
});

test("coverage warnings include other ranked queries but ignore stale and unrelated markets", () => {
  const version = { id: "v", version: "1", platform: "IOS", state: "READY_FOR_SALE", listings: [listing] };
  const samples = [
    { ...s, term: "saw", rank: 3 },
    { ...s, term: "wood", country: "JP", rank: 1 },
    { ...s, term: "wood", country: "DE", rank: 2 },
    { ...s, term: "SAW", rank: null, day: "2026-01-02", checkedAt: "2026-01-02T10:00:00Z" },
  ];
  const rows = localePlan(version, { samples, seeds: [] }, [{ ...listing, term: "panel", keywords: "sheet" }]);
  expect(rows.find((r) => r.locale === "en-US")?.proposal?.reducedCoverage).toEqual([
    { country: "JP", term: "wood", rank: 1, before: 100, after: 0, checkedAt: s.checkedAt, missing: ["wood"], lostCompound: false },
  ]);
});

test.each([
  { rank: 11, returned: 10 },
  { rank: 0 },
  { rank: 1.5 },
  { returned: 15.5 },
  { returned: 201 },
  { checkedAt: "oops" },
  { checkedAt: "" },
  { checkedAt: "!" },
  { checkedAt: "2026-01-02" },
  { checkedAt: "2026-01-02T10:00:00" },
  { checkedAt: "2026-01-01T08:00:00Z" },
  { rank: null, returned: -1 },
])("an invalid latest observation never revives a prior rank or scores a seeded proposal: %o", (invalid) => {
  const version = { id: "v", version: "1", platform: "IOS", state: "READY_FOR_SALE", listings: [listing] };
  const old = { ...s, term: "wood" };
  const samples = [{ ...old, term: "WOOD", day: "2026-01-02", checkedAt: "2026-01-02T10:00:00Z", ...invalid }, old];
  const input = { ...listing, term: "wood", keywords: "saw" };
  const seeds = [{ country: "US", term: "wood", popularity: 5 }];
  expect(rankedChanges(listing, input, samples)).toEqual([]);
  const row = localePlan(version, { samples, seeds }, [input]).find((r) => r.locale === listing.locale);
  expect(row).toMatchObject({
    sampledCountries: [],
    proposal: { evidence: [], reducedCoverage: [], lostPhrases: [], otherLosses: [] },
  });
});

test("a ranked phrase can leave visible copy without losing any of its words", () => {
  const source = { ...listing, name: "Workshop: CUT-list", subtitle: "Sheet planner" };
  const version = { id: "v", version: "1", platform: "IOS", state: "READY_FOR_SALE", listings: [source] };
  const samples = [
    { ...s, term: "cut list" },
    { ...s, term: "sheet planner", country: "JP", rank: 6 },
    { ...s, term: "sheet planner", country: "DE", rank: 1 },
    { ...s, term: "work", rank: 2 },
    { ...s, term: "list sheet", rank: 3 },
    { ...s, term: "workshop", rank: 2 },
    { ...s, term: "WORKSHOP", rank: null, day: "2026-01-02", checkedAt: "2026-01-02T10:00:00Z" },
  ];
  const input = { ...listing, term: "wood", name: "Sheet cut", subtitle: "List", keywords: "planner,wood" };
  const forCopy = (copy: typeof input) =>
    localePlan(version, { samples, seeds: [] }, [copy]).find((r) => r.locale === "en-US")?.proposal;
  expect(forCopy(input)?.reducedCoverage).toEqual([]);
  expect(forCopy(input)?.lostPhrases).toMatchObject([
    { country: "JP", term: "sheet planner", lostFrom: "subtitle", before: 100, after: 100 },
    { country: "US", term: "cut list", lostFrom: "name", before: 100, after: 100 },
  ]);
  expect(forCopy({ ...input, name: "Sheet planner", subtitle: "Cut list" })?.lostPhrases).toEqual([]);
  const removed = forCopy({ ...input, keywords: "wood" });
  expect(removed?.reducedCoverage).toMatchObject([{ term: "sheet planner", after: 50 }]);
  expect(removed?.lostPhrases).toHaveLength(2);
});

test("cleanup preserves distinct compounds whose parts occur in separate terms", () => {
  const ja = { name: "Pulse", subtitle: "心拍数・脈拍測定", keywords: "心拍計,脈拍計,脈拍計,心拍数" };
  expect(optimize(ja, "ja")).toMatchObject({ keywords: "心拍計,脈拍計", removed: ["脈拍計", "心拍数"] });
  expect(optimize({ ...ja, subtitle: "心拍計・脈拍計" }, "ja").keywords).toBe("心拍数");
  expect(optimize({ ...ja, subtitle: "脈拍計測", keywords: "脈拍計" }, "ja").keywords).toBe("脈拍計");
  expect(optimize({ ...ja, name: "税金計算機", subtitle: "", keywords: "税金計算,税務" }, "ja").keywords).toBe(
    "税金計算,税務",
  );
  expect(optimize({ ...ja, subtitle: "脈拍 計", keywords: "脈拍計" }, "ja").keywords).toBe("脈拍計");
  expect(optimize({ ...listing, keywords: "panel planner,planner panel,wood,wood" }, "en-US").keywords).toBe("wood");
});

test.each([
  ["en-US", "C# Tutor", "C++,code", "C++,code"],
  ["en-US", "Save 50", "50%,price", "50%,price"],
  ["en-US", "C++ Tutor", "C#,C,Ｃ＋＋,code", "C#,C,code"],
  ["en-US", "Tutor", "C++,C#,Ｃ＋＋,C", "C++,C#,C"],
  ["ja", "脈拍計+", "脈拍計,脈拍計＋", "脈拍計"],
  ["ja", "脈拍 計 測定", "脈拍計 測定", "脈拍計 測定"],
])("cleanup preserves distinct wording in %s with %s and %s", (locale, name, keywords, expected) => {
  expect(optimize({ name, subtitle: "", keywords }, locale).keywords).toBe(expected);
});

test("locale cleanup, relevance and rival title scores agree on attached symbols", () => {
  const source = { ...listing, name: "C# Tutor", keywords: "C++,code" };
  const version = { id: "v", version: "1", platform: "IOS", state: "READY_FOR_SALE", listings: [source] };
  const sample = { ...s, term: "C++", top: [{ ...top[0], name: "C# Tutor" }, { ...top[1], name: "Ｃ＋＋ Tutor" }] };
  const data = { samples: [sample], seeds: [{ country: "US", term: "Ｃ＋＋", popularity: 5 }] };
  const forCopy = (keywords: string) => localePlan(version, data, [{ ...source, term: "C++", keywords }])
    .find((r) => r.locale === source.locale)?.proposal;
  expect(forCopy(source.keywords)?.cleanup.keywords).toBe("C++,code");
  expect(forCopy("code")).toMatchObject({
    before: 100, after: 0,
    evidence: [{ relevance: 0, popularity: 5, exact: 1, titleRarity: 50 }],
    reducedCoverage: [{ term: "C++", missing: ["c++"], before: 100, after: 0 }],
  });
});

test("commas in a keyword list separate numeric keywords for scoring and suggestions", () => {
  const source = { ...listing, name: "Save 50", keywords: "25,50%" };
  const result = plan(source, [], [{ ...s, term: "50%" }], []);
  expect(result.ranked[0].relevance).toBe(100);
  expect(result.suggestions.find((r) => r.term === "50%")?.gap).toBe(false);
  expect(result.proposal.keywords).toBe("25,50%");
});

test.each([
  ["ja", "脈拍計 測定", "脈拍 計 測定"],
  ["en-US", "C++17", "C++ 17"],
])("an exact title must preserve joined wording in %s for %s", (locale, term, separated) => {
  const rivals = [{ ...top[0], name: separated }, { ...top[1], name: term }];
  expect(score({ ...s, term, top: rivals }, listing, locale)).toMatchObject({ exact: 1, titleRarity: 50 });
});

test("all Apple markets and metadata locales are addressable and scoped", () => {
  expect(new Set(markets.map((m) => m.code)).size).toBe(175);
  expect(new Set(markets.map((m) => m.territory)).size).toBe(175);
  expect(new Set(markets.flatMap((m) => m.locales))).toEqual(new Set(Object.keys(languages)));
  expect(Object.keys(languages)).toHaveLength(50);
  expect(markets.find((m) => m.code === "IN")?.locales).toContain("bn-BD");
  expect(actions.search.parse({ appId: "123", term: "肌分析", country: "jp" })).toEqual({
    appId: "123",
    term: "肌分析",
    country: "JP",
    platform: "IOS",
  });
  for (const [prop, value] of [
    ["appId", "../config"],
    ["term", " "],
    ["country", "ZZ"],
  ]) {
    expect(actions.search.safeParse({ appId: "123", term: "test", country: "US", [prop]: value }).success).toBe(false);
  }
  expect(
    actions.seeds.safeParse({ appId: "1", country: "US", seeds: [{ term: "valid", popularity: 6 }] }).success,
  ).toBe(false);
});

test("easier markets, observed positions, stronger fit and measured demand improve estimates", () => {
  const base = score(s, listing, "en-US");
  expect(base).toMatchObject({ difficulty: 70, relevance: 0, confidence: "High", exact: 10, median: 99 });
  const easy = { ...s, top: top.map((r) => ({ ...r, name: "Unrelated", ratings: 0 })) };
  expect(score(easy, listing, "en-US").priority!).toBeGreaterThan(base.priority!);
  expect(score({ ...s, rank: null }, listing, "en-US").priority!).toBeLessThan(base.priority!);
  expect(score(s, listing, "en-US", 5).priority!).toBeGreaterThan(score(s, listing, "en-US", 1).priority!);
  const draft = { ...listing, keywords: "waste" };
  expect(score(s, draft, "en-US").difficulty).toBe(base.difficulty);
  expect(score(s, draft, "en-US").priority!).toBeGreaterThan(base.priority!);
  expect(score({ ...s, top: [] }, listing, "en-US")).toMatchObject({
    priority: null,
    difficulty: null,
    chance: null,
    confidence: "Low",
  });
  expect(preview(draft, plan(listing, [], [s], []).ranked, "en-US")).toEqual([
    { term: "waste", before: 0, after: 100 },
  ]);
});

test("proposals need owned evidence and independent support, preserve byte budgets", () => {
  expect(plan(listing, [], [s], []).proposal.added).toEqual(["waste"]);
  expect(plan({ ...listing, description: "" }, [], [s], []).proposal.added).toEqual([]);
  expect(
    plan(listing, [], [{ ...s, term: "the", top: top.map((t) => ({ ...t, name: "the app" })) }], []).proposal.added,
  ).toEqual([]);
  const keywords = "木".repeat(33);
  expect(bytes(keywords)).toBe(99);
  expect(issues({ ...listing, keywords: keywords + "材" })).not.toEqual([]);
  expect(optimize({ ...listing, keywords }, "ja", ["材"])).toMatchObject({ keywords, overflow: ["材"] });
  expect(optimize({ ...listing, keywords: "panel,wood,WOOD, saw" }, "en-US").keywords).toBe("wood,saw");
  expect(csv([["=formula", 'a"b', "+x", " @ABC", -1, null]])).toContain('"\'=formula"');
});

test("CSV protects normalized formula prefixes and preserves the exact localized query", () => {
  expect(csv([["＝1+1", "　＋text", "＠name", "－abc", "木材＋板"]])).toBe(
    '"\'＝1+1","\'　＋text","\'＠name","\'－abc","木材＋板"',
  );
});

test("sample merges preserve past days and country, watches preserve transfer dates and settings", () => {
  const later = { ...s, day: "2026-01-02", checkedAt: "2026-01-02T10:00:00Z", rank: 2 };
  const ca = { ...later, country: "CA" };
  expect(mergeSamples([later], [s, ca, { ...later, checkedAt: "2026-01-02T09:00:00Z" }])).toHaveLength(3);
  expect(latest([later, s, ca])).toEqual([later, ca]);
  const config = {
    apps: { "1": { countFrom: s.day, hidden: true, archived: false, keywords: [{ country: "ca", term: "wood" }] } },
  };
  const watched = toggle(config, "1", "US", "wood", true);
  expect(watched.apps["1"].keywords).toHaveLength(2);
  expect(toggle(watched, "1", "us", "Wood", false)).toEqual(config);
});

test("an untimed sample blocks older evidence through daily merges until a later day is observed", () => {
  const missing = { ...s, day: "2026-01-02", checkedAt: "" };
  const later = { ...s, day: "2026-01-03", checkedAt: "2026-01-03T08:00:00Z", rank: null };
  const merged = mergeSamples([s], [missing]);
  expect(merged).toEqual([s, missing]);
  expect(latest(merged)).toEqual([]);
  expect(latest([later, { ...missing, checkedAt: "oops" }, s])).toEqual([later]);
});

test("same-day untimed results suppress current evidence without erasing measured checks", () => {
  const invalid = { ...s, checkedAt: "!", rank: null };
  for (const [first, second] of [[s, invalid], [invalid, s]]) {
    expect(mergeSamples([first], [second])).toEqual([s]);
    expect(latest([first, second])).toEqual([]);
  }
});

test("a later instant wins in both selectors even with different timestamp precision and offsets", () => {
  const later = { ...s, checkedAt: "2026-01-01T10:00:00.500Z", rank: 6 };
  const earlier = { ...s, checkedAt: "2026-01-01T11:30:00+02:00", rank: 7 };
  for (const samples of [[s, later, earlier], [earlier, later, s]]) {
    expect(latest(samples)).toEqual([later]);
    expect(mergeSamples(null, samples)).toEqual([later]);
  }
});

test("the stored day must match the instant in Berlin, including local midnight and daylight saving time", () => {
  const winter = { ...s, day: "2026-01-02", checkedAt: "2026-01-01T23:15:00Z" };
  const invalid = { ...s, day: "2026-01-03", checkedAt: "2026-01-01T08:00:00Z" };
  const summer = { ...s, day: "2026-07-02", checkedAt: "2026-07-01T17:15:00-05:00" };
  expect(latest([s, winter])).toEqual([winter]);
  expect(latest([invalid, winter])).toEqual([]);
  expect(latest([winter, invalid])).toEqual([]);
  expect(latest([invalid, summer])).toEqual([summer]);
  expect(latest([{ ...s, day: "2026-03-03", checkedAt: "2026-02-31T10:00:00Z" }])).toEqual([]);
});

test("conflicting readings at the same instant remain ambiguous until a later check", () => {
  const conflict = { ...s, checkedAt: "2026-01-01T11:00:00+01:00", rank: 11, returned: 10 };
  const later = { ...s, checkedAt: "2026-01-01T10:01:00Z", rank: 1 };
  for (const other of [conflict, { ...conflict, rank: null }]) {
    expect(latest([s, other])).toEqual([]);
    expect(latest([other, s])).toEqual([]);
    expect(latest([other, s, later])).toEqual([later]);
  }
});

test("a missing or pending day is never counted as zero", () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({
    day: "2026-01-" + String(i + 1).padStart(2, "0"),
    impressions: 4,
    pageViews: 1,
    downloads: 1,
    bySource: { "App Store search": 1 },
    trafficBySource: { "App Store search": { impressions: 4, pageViews: 1 } },
    sessions: 0,
    activeDevices: 0,
    deletions: 0,
    crashes: 0,
  }));
  expect(compare(rows, "2026-01-15")).toMatchObject({ search: 7, previous: 7, impressions: 28 });
  expect(
    compare(
      rows.filter((_, i) => i !== 10),
      "2026-01-15",
    ),
  ).toMatchObject({ search: null, previous: 7, impressions: null });
  expect(
    compare(
      rows.map((r, i) => (i === 8 ? { ...r, downloadsPending: true } : r)),
      "2026-01-15",
    ).search,
  ).toBeNull();
});

test("a late Discovery report keeps the newest downloads and compares two earlier complete weeks", () => {
  const series = Array.from({ length: 15 }, (_, i) => ({
    day: "2026-01-" + String(i + 1).padStart(2, "0"),
    downloads: i === 14 ? 8 : 1,
    bySource: { "App Store search": i === 14 ? 8 : 1 },
    impressions: i < 7 ? 10 : 4,
    pageViews: 1,
    trafficBySource: { "App Store search": { impressions: i < 7 ? 10 : 4, pageViews: 1 } },
    sessions: 0,
    activeDevices: 0,
    deletions: 0,
    crashes: 0,
  }));
  const missing = { ...series[14], impressions: 0, pageViews: 0, trafficBySource: undefined };
  const late = [...series.slice(0, 14), missing];
  const view = (rows: Parameters<typeof compare>[0]) => compare(rows, "2026-01-16");
  expect(view(late)).toMatchObject({
    through: "2026-01-15", search: 14, previous: 7, impressions: null,
    completeWeeks: { through: "2026-01-14", impressions: 28, previousImpressions: 70, search: 7, previous: 7 },
  });
  expect(view([...series.slice(0, 14), { ...missing, discoveryReported: true }]).completeWeeks).toEqual({
    through: "2026-01-15", impressions: 24, previousImpressions: 64, search: 14, previous: 7,
  });
  expect(view(series).completeWeeks?.impressions).toBe(28);
  expect(view(late.slice(1)).completeWeeks).toBeNull();
  expect(view(late.map((r, i) => i === 10 ? { ...r, downloadsPending: true } : r)).completeWeeks).toBeNull();
  expect(view(late.map((r, i) => i === 3 ? { ...r, downloads: 17 } : r)).completeWeeks).toBeNull();
  expect(view(late.map((r, i) => i === 3 ? { ...r, impressions: 23 } : r)).completeWeeks).toBeNull();
  expect(view(late.map((r, i) => i === 3 ? { ...r, pageViews: 0, impressions: 0, discoveryReported: true } : r)).completeWeeks).toBeNull();
  expect(view([]).completeWeeks).toBeNull();
});

test("scheduled rank collection reuses top ten without an extra fetch", async () => {
  const api = vi.fn(async () =>
    Response.json({ resultCount: 1, results: [{ trackId: 123, trackName: "Test", userRatingCount: 1 }] }),
  );
  vi.stubGlobal("fetch", api);
  const rows = await collectKeywordRanks("123", [{ country: "us", term: "test" }]);
  expect(rows.rows[0]).toMatchObject({ rank: 1, returned: 1, top: [{ id: "123", ratings: 1 }] });
  expect(api).toHaveBeenCalledTimes(1);
});

test("only finite numbers can bypass CSV text escaping on negative changes", () => {
  expect(csv([[-17, "-17", "-2+3", -Infinity, 0, null]])).toBe(
    '"-17","\'-17","\'-2+3","\'-Infinity","0",""',
  );
});

test("anchor on a reported day and keep Downloads and Discovery evidence independent", () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({
    day: "2026-01-" + String(i + 1).padStart(2, "0"),
    downloads: 1, bySource: { "App Store search": 1 },
    impressions: 4, pageViews: 1, trafficBySource: { "App Store search": { impressions: 4, pageViews: 1 } },
    sessions: 0, activeDevices: 0, deletions: 0, crashes: 0,
  }));
  const view = (change: Partial<Parameters<typeof compare>[0][number]>, index = 11) =>
    compare(rows.map((r, i) => i === index ? { ...r, ...change } : r), "2026-01-16");
  const placeholder = { downloads: 0, bySource: {} };
  expect(view(placeholder)).toMatchObject({ search: null, previous: 7, impressions: 28, completeWeeks: null });
  expect(view(placeholder, 14)).toMatchObject({
    through: "2026-01-14", search: 7, completeWeeks: { through: "2026-01-14" },
  });
  expect(view({ ...placeholder, downloadsProcessed: "2026-01-16" })).toMatchObject({
    search: 6, impressions: 28, completeWeeks: { search: 6, previous: 7 },
  });
  for (const date of ["2026-01-11", "2026-01-17", "2026-02-31", ""]) {
    expect(view({ downloadsProcessed: date })).toMatchObject({ search: null, impressions: 28, completeWeeks: null });
    expect(view({ discoveryProcessed: date })).toMatchObject({ search: 7, impressions: null, completeWeeks: null });
  }
  expect(compare([...rows, rows[11], rows[11]], "2026-01-16")).toMatchObject({
    search: null, impressions: null, completeWeeks: null,
  });
  expect(compare([{ ...rows[0], ...placeholder }], "2026-01-16")).toMatchObject({ through: "", search: null });
  const large = Number.MAX_SAFE_INTEGER;
  expect(view({
    downloads: large, bySource: { "App Store search": large },
    impressions: large, trafficBySource: { "App Store search": { impressions: large, pageViews: 1 } },
  })).toMatchObject({ search: null, impressions: null, completeWeeks: null });
});

test("explains literal coverage without giving credit for spelling or plural variants", () => {
  const copy = { name: "Scanner Wi-Fi", subtitle: "Dispositivos conectados", keywords: "rede,scanner" };
  expect(wordOrigins("scanner wifi", copy, "pt-BR")).toMatchObject({
    matched: 1, total: 2, sequence: [],
    words: [
      { word: "scanner", fields: ["name", "keywords"] },
      { word: "wifi", fields: [], variants: [{ field: "name", text: "wi-fi" }] },
    ],
  });
  const result = wordOrigins("scanner wi fi", copy, "pt-BR");
  expect(result).toMatchObject({ matched: 3, total: 3, sequence: ["name"] });
  expect(wordOrigins("dispositivo conectado", copy, "pt-BR").matched).toBe(0);
  expect(wordOrigins("wifi", { ...copy, name: "wi fi" }, "pt-BR").words[0].variants).toEqual([]);
  expect(wordOrigins("wifi", { ...copy, name: "Fast-Wi-Fi-2" }, "pt-BR").words[0].variants).toEqual([]);
  expect(wordOrigins("wifi", { ...copy, name: "Wi‑Fi" }, "pt-BR").words[0].variants).toHaveLength(1);
});

test("respects title-only comparisons, repeated words, keyword boundaries and symbols", () => {
  const copy = { name: "C++", subtitle: "Test", keywords: "2,3,test,red-blue" };
  const full = wordOrigins("C++ test test 2 3 C", copy, "en-US");
  expect(full).toMatchObject({ matched: 5, total: 6, sequence: [] });
  expect(full.words[1].fields).toEqual(["subtitle", "keywords"]);
  expect(wordOrigins("2 3", copy, "en-US").sequence).toEqual([]);
  const limited = wordOrigins("C++ test redblue", copy, "en-US", true);
  expect(limited).toMatchObject({ matched: 1, total: 3, checked: ["name"], sequence: [] });
  expect(limited.words[2].variants).toEqual([]);
  expect(wordOrigins("---", copy, "en-US").total).toBe(0);
});

test("ignores direction marks only in the word comparison", () => {
  const copy = { name: "فحص الشبكة", subtitle: "", keywords: "هاتف" };
  for (const mark of ["\u061c", "\u200e", "\u200f"]) {
    const marked = "فحص" + mark + " الشبكة";
    expect(fold(marked)).not.toBe(fold(copy.name));
    expect(bytes(marked)).toBe(bytes(copy.name) + bytes(mark));
    expect(relevance(marked, copy, "ar-SA")).toBe(100);
    expect(relevance(marked, { ...copy, name: "فحص" }, "ar-SA")).toBe(50);
    expect(wordOrigins(copy.name, { ...copy, name: marked }, "ar-SA").sequence).toEqual(["name"]);
  }
  expect(relevance("کیا", { ...copy, name: "ک\u200cیا" }, "ur-PK")).toBe(0);
  expect(relevance("café", { ...copy, name: "Cafe" }, "fr-FR")).toBe(0);
});
