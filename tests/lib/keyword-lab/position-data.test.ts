import { afterEach, expect, test, vi } from "vitest";
import { run } from "@/lib/keyword-lab/service";
import { configPath, keywordsPath, runStatusPath } from "@/lib/store/paths";
import { addDays, berlinDay } from "@/lib/dates";
import { positionPage } from "@/lib/keyword-lab/release-positions";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
vi.mock("@/lib/keyword-lab/apple", () => ({}));

const appId = "122";
const published = {
  version: "2.0", baseline: "1.5", recorded: "2026-03-26", release: "2026-03-24",
  status: "LIVE", changes: [], caveats: [],
};
const input = { appId, version: "2.0", days: 7 as const };
const instant = (term: string, checkedAt: string, rank: number) => ({
  term, country: "de", day: berlinDay(new Date(checkedAt)), checkedAt, returned: 80, rank, top: [],
});
const requests = (entries: unknown[], options: { archived?: boolean; countFrom?: string } = {}) => {
  vi.useFakeTimers().setSystemTime(new Date("2026-04-04T02:00:00Z"));
  const files = new Map<string, unknown>([
    [configPath(), { apps: { [appId]: options } }],
    [runStatusPath(), { activeAppIds: [appId] }],
    ["data/122/keyword-lab/releases.json", entries],
    [keywordsPath(appId, "2026-03"), [
      instant("cut", "2026-03-18T13:00:00.000Z", 7),
      instant("cut", "2026-03-23T23:00:00.000Z", 10),
      instant("CUT", "2026-03-24T11:00:00.000Z", 1),
    ]],
    ["data/122/keyword-lab/IOS-2026-04.json", [
      instant("cut", "2026-03-31T23:50:00.000Z", 5),
      instant("cut", "2026-04-01T01:00:00.000Z", 3),
      instant("sheet", "2026-03-31T22:04:00.000Z", 9),
    ]],
    ["data/122/keyword-lab/positions-IOS.json", { appId, platform: "IOS", positions: [
      { country: "DE", term: "sheet", rank: 20, returned: 39, checkedAt: "2026-03-20T08:01:00.000Z" },
    ] }],
  ]);
  db.readJson.mockImplementation((p: string, fallback: unknown) => files.get(p) ?? fallback);
  return files;
};
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

test("reread official release anchors and existing positions only, even when called from the authenticated route", async () => {
  requests([published, { ...published, version: "2.1", release: "2026-03-29" }]);
  const result = await run("releasePositions", input, true);
  expect(result).toMatchObject({
    release: "2026-03-24", from: "2026-03-17", through: "2026-03-31", overlap: true, open: false,
    rows: [
      { term: "sheet", change: 11, before: { source: "catalog-position" }, after: { rank: 9 } },
      { term: "cut", change: 5, before: { rank: 10, observedDays: 2 }, after: { rank: 5, observedDays: 1 } },
    ],
  });
  const paths = db.readJson.mock.calls.map(([p]) => p);
  expect(paths).toContain("data/122/keyword-lab/IOS-2026-04.json");
  expect(paths.some((p) => /MAC_OS|reviews|analytics|drafts/.test(p))).toBe(false);
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("keep both sides of imported source data across the Berlin midnight boundary", async () => {
  const files = requests([published]);
  const stored = (time: string, rank: number, term = "solo") => ({
    term, country: "DE", returned: 80, rank, checkedAt: time,
  });
  const catalog = [
    stored("2026-03-19T10:00:00.000Z", 10, "raw"),
    stored("2026-03-23T23:00:00.000Z", 5, "raw"),
    stored("2026-03-23T22:44:00.000Z", 6),
    stored("2026-03-30T00:01:00.000Z", 4),
    stored("2026-03-23T22:50:00.000Z", 1, "conflict"),
    stored("2026-03-23T22:50:00.000Z", 3, "conflict"),
    stored("2026-03-27T23:59:00.000Z", 13, "raw"),
  ];
  files.set("data/122/keyword-lab/positions-IOS.json", { appId, platform: "IOS", positions: catalog });
  files.set(keywordsPath(appId, "2026-03"), [
    instant("raw", "2026-03-24T11:00:00.000Z", 1),
    instant("raw", "2026-03-27T11:00:00.000Z", 8),
  ]);
  const result = await run("releasePositions", input);
  expect(result.conflicts).toBe(1);
  expect(result.rows.find((row) => row.term === "raw")).toMatchObject({
    change: -3, status: "down", before: { rank: 5, source: "catalog-position" }, after: { rank: 8, source: "sample" },
  });
  expect(result.rows.find((row) => row.term === "solo")).toMatchObject({ change: 2, status: "up" });
  expect(result.rows.some((row) => row.term === "conflict")).toBe(false);
  for (const metadata of [{ appId: "123", platform: "IOS" }, { appId, platform: "MAC_OS" }]) {
    files.set("data/122/keyword-lab/positions-IOS.json", { ...metadata, positions: catalog });
    const guarded = await run("releasePositions", input);
    expect(guarded.rows.some((row) => row.term === "solo")).toBe(false);
  }
});

test("a transfer cutoff excludes a pre-transfer observation on the same Berlin day", async () => {
  requests([published], { countFrom: "2026-03-24" });
  const report = await run("releasePositions", { ...input, days: 28 });
  expect(report.open).toBe(true);
  expect(report.from).toBe("2026-03-24");
  expect(report.rows).toHaveLength(2);
  expect(report.rows.every((row) => row.before === null && row.change === null)).toBe(true);
});

test("only offer the comparison for a unique, live, supported version", async () => {
  for (const [entries, flag] of [
    [[published], true], [[published, published], false], [[{ ...published, baseline: "2.0" }], false],
    [[{ ...published, version: "bad" }], false], [[{ ...published, status: "IN_REVIEW", release: null }], false],
  ] as const) {
    requests([...entries]);
    const reports = await run("outcomes", { appId });
    expect(reports).toHaveLength(entries.length);
    expect(reports.every((r) => r.canComparePositions === flag)).toBe(true);
  }
});

test("archived, external, ambiguous and unpublished releases never load rank files", async () => {
  for (const [entries, options] of [
    [[published], { archived: true }],
    [[published, published], {}],
    [[{ ...published, status: "WAITING_FOR_REVIEW", release: null }], {}],
    [[{ ...published, release: "2026-04-05" }], {}],
    [[{ ...published, baseline: "" }], {}],
    [[{ ...published, version: "1.5", release: "2026-03-09" }, published], { countFrom: "2026-03-15" }],
  ] as const) {
    requests([...entries], options);
    await expect(run("releasePositions", input)).rejects.toThrow();
  }
  await expect(run("releasePositions", { ...input, appId: "123" })).rejects.toThrow("Portfolio app required");
  expect(db.readJson.mock.calls.some(([p]) => /IOS-|keywords\//.test(p))).toBe(false);
  expect(db.writeJson).not.toHaveBeenCalled();
});

const prior = { ...published, version: "1.5", baseline: "", release: "2026-03-19" };
const successor = { ...published, version: "2.1", baseline: "2.0", release: "2026-03-27" };

test("selects again inside both release boundaries, excluding all three launch days", async () => {
  const files = requests([successor, prior, published]);
  const march = files.get(keywordsPath(appId, "2026-03")) as unknown[];
  march.push(
    instant("cut", "2026-03-19T23:12:00.000Z", 50),
    instant("cut", "2026-03-25T10:12:00.000Z", 8),
    instant("cut", "2026-03-26T23:12:00.000Z", 6),
    instant("cut", "2026-03-27T00:00:00.000Z", 7),
  );
  for (const days of [7, 28] as const) {
    const report = await run("releasePositions", { ...input, days, betweenReleases: true });
    expect(report).toMatchObject({
      days, from: "2026-03-20", through: "2026-03-26", overlap: true, open: false,
      boundaries: { baseline: "2026-03-19", next: "2026-03-27", sameDay: false },
      rows: [
        { term: "cut", before: { rank: 10, observedDays: 1 }, after: { rank: 6, observedDays: 2 }, change: 4 },
        { term: "sheet", before: { rank: 20 }, after: null, status: "missingAfter" },
      ],
    });
  }
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("bounds stay within the requested days and ignore future dates and unshipped plans", async () => {
  requests([
    { ...prior, release: "2026-02-08" }, published,
    { ...successor, status: "WAITING_FOR_REVIEW", release: null },
    { ...successor, version: "2.2", release: "2026-04-06" },
  ]);
  const report = await run("releasePositions", { ...input, betweenReleases: true });
  expect(report).toMatchObject({
    from: "2026-03-17", through: "2026-03-31", overlap: false, boundaries: { baseline: "2026-02-08", next: null },
  });
  const calendar = await run("releasePositions", { ...input, betweenReleases: false });
  expect(report.rows).toEqual(calendar.rows);
  expect(calendar).not.toHaveProperty("boundaries");
});

test("missing or ambiguous baselines cannot produce a before reading", async () => {
  for (const rows of [[], [prior, prior], [prior, { ...prior, version: "1.6" }],
    [prior, { ...prior, version: "1.6", release: "2026-03-21" }]]) {
    requests([...rows, published]);
    const report = await run("releasePositions", { ...input, betweenReleases: true });
    expect(report.boundaries?.baseline).toBeNull();
    expect(report.from).toBe(published.release);
    expect(report.rows.length).toBeGreaterThan(0);
    expect(report.rows.every(p => p.status === "missingBefore")).toBe(true);
  }
});

test("versions that ship on the same UTC day or consecutive days do not borrow adjacent observations", async () => {
  for (const sameDay of [true, false]) {
    requests([
      { ...prior, release: "2026-03-23" }, published,
      { ...successor, release: sameDay ? published.release : "2026-03-25" },
    ]);
    const result = await run("releasePositions", { ...input, betweenReleases: true });
    expect(result).toMatchObject({ from: published.release, through: published.release, boundaries: { sameDay }, rows: [] });
  }
});

test("a same-day collision is already closed on launch day", async () => {
  requests([prior, published, { ...successor, release: published.release }]);
  vi.setSystemTime(new Date("2026-03-24T11:00:00Z"));
  const result = await run("releasePositions", { ...input, betweenReleases: true });
  expect(result).toMatchObject({ open: false, boundaries: { sameDay: true }, rows: [] });
});

function withSearch() {
  const files = requests([published]);
  const weeks = Array.from({ length: 14 }, (_, i) => {
    const day = addDays("2026-03-19", i);
    const count = i < 7 ? 1 : 0;
    const pages = { list: count, product: 0, other: 0 };
    return {
      day, impressions: 8, pageViews: 3, downloads: 2, discoveryReported: true,
      discoveryProcessed: day, downloadsProcessed: day, downloadsPending: false,
      bySource: { "App Store search": 2 },
      trafficBySource: { "App Store search": { impressions: 8, pageViews: 3 } },
      searchDiscoveryByCountry: { DE: { impressions: 8, pageViews: 3, productViews: 2 } },
      searchDownloadsByCountry: { DE: count, US: 2 - count },
      searchDownloadPages: { list: 2, product: 0, other: 0 },
      searchDownloadPagesByCountry: { DE: pages, US: { ...pages, list: 2 - count } },
    };
  });
  // An April date replayed in the previous partition must not hide the April file.
  files.set("data/122/analytics/2026-03.json", [...weeks.slice(0, 13), { ...weeks[13], discoveryProcessed: "bad" }]);
  files.set("data/122/analytics/2026-04.json", weeks.slice(13));
  return { files, weeks };
}

test("recent Search aligns with Insights across months, counts each storefront once and stays outside ranking dates", async () => {
  withSearch();
  const report = await run("releasePositions", { ...input, includeRecentSearch: true });
  expect(report.recentSearch?.rows.map(r => r.country)).toEqual(["DE"]);
  const result = positionPage(report, undefined, 0, 1);
  expect(result.rows).toHaveLength(1);
  expect(result.recentSearch?.rows).toHaveLength(1);
  expect(result.recentSearch).toMatchObject({
    through: "2026-04-01", dates: ["2026-03-26", "2026-03-27", "2026-03-28", "2026-03-29", "2026-03-30", "2026-03-31", "2026-04-01"],
    rows: [{ country: "DE", queries: 2, impressions: [56, 56], views: [14, 14], downloads: [7, 0], pages: { list: [7, 0] } }],
  });
  const exact = positionPage(report, "DE", 1, 1, { term: "CUT", exact: true });
  expect(exact.rows).toEqual([]);
  expect(exact.recentSearch?.rows[0]).toMatchObject({ queries: 1, downloads: [7, 0] });
  expect(positionPage(report, "US", 0, 10).recentSearch?.rows).toEqual([]);
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("incomplete releases retain only the same weekdays for traffic and firsts, or leave firsts unknown", async () => {
  const { weeks, files } = withSearch();
  const read = async () => (await run("releasePositions", { ...input, includeRecentSearch: true })).recentSearch;
  Object.assign(weeks[0], { downloadsPending: true, downloadsProcessed: undefined, downloads: 0, bySource: undefined });
  const subset = await read();
  expect(subset?.dates).toHaveLength(6);
  expect(subset?.dates).not.toContain("2026-03-26");
  expect(subset?.rows.find(r => r.country === "DE")).toMatchObject({
    impressions: [48, 48], views: [12, 12], downloads: [6, 0], pages: { list: [6, 0] },
  });
  weeks[1].searchDownloadsByCountry.DE = 99;
  const trafficOnly = await read();
  expect(trafficOnly?.rows[0].downloads).toBeUndefined();
  expect(trafficOnly?.rows[0].impressions).toEqual([56, 56]);
  files.set("data/122/analytics/2026-04.json", [weeks[13], weeks[13]]);
  expect(await read()).toBeNull();
  files.set("data/122/analytics/2026-04.json", [{ day: null }]);
  expect((await run("releasePositions", { ...input, includeRecentSearch: true })).rows).toHaveLength(2);
});

test("country context requires an active visible app and respects its history cutoff", async () => {
  for (const options of [{ hidden: true }, { countFrom: "2026-03-20" }]) {
    const { files } = withSearch();
    files.set(configPath(), { apps: { [appId]: options } });
    const report = await run("releasePositions", { ...input, includeRecentSearch: true });
    expect(report.recentSearch).toBeNull();
    expect(db.readJson.mock.calls.some(([p]) => p.includes("/analytics/"))).toBe(false);
  }
});

test("absent storefronts get zeros only for metrics reconciled across both weeks", async () => {
  const { files, weeks } = withSearch();
  files.set("data/122/keyword-lab/IOS-2026-04.json", [
    { ...instant("split", "2026-04-01T01:00:00.000Z", 5), country: "FR" },
  ]);
  const read = async () => positionPage(
    await run("releasePositions", { ...input, days: 28, includeRecentSearch: true }), "FR", 0, 10,
  ).recentSearch?.rows[0];
  expect(await read()).toMatchObject({ country: "FR", impressions: [0, 0], downloads: [0, 0] });
  weeks[1].searchDownloadsByCountry.DE = 99;
  expect((await read())?.downloads).toBeUndefined();
});
