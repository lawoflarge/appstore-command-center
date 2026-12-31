import { test, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ensureOngoingRequest, parseAnalyticsCsv, parseAnalyticsCsvs, parseAnalyticsGroups, reconciledTraffic } from "@/lib/sources/analytics";

const engagementCsv = readFileSync(__dirname + "/../../fixtures/analytics-app-store-engagement.csv", "utf8");
const downloadsCsv = readFileSync(__dirname + "/../../fixtures/analytics-app-downloads.csv", "utf8");

const pageHeader = "Date,Download Type,Source Type,Page Type,Counts";
const firstSearch = "2026-03-01,First-time download,App Store search,";
const withPages = (values: string[]) => [pageHeader, ...values.map((v) => firstSearch + v)].join("\n");

test.each(["", "  ", firstSearch + "7", "Date,Download Type,Counts,Counts"])(
  "an empty or damaged named segment cannot replace a complete download snapshot (%j)", (bad) => {
    const report = "App Downloads Standard";
    const groups = [
      { report, processingDate: "2026-03-02", segments: [withPages(["No page,9"])] },
      { report, processingDate: "2026-03-03", segments: [withPages(["Product page,2"]), bad] },
    ];
    expect(parseAnalyticsGroups(groups)["2026-03-01"]).toMatchObject({
      downloads: 9, downloadsProcessed: "2026-03-02", searchDownloadPages: { list: 9, product: 0, other: 0 },
    });
    groups[1].segments[1] = pageHeader;
    expect(parseAnalyticsGroups(groups)["2026-03-01"].downloads).toBe(2);
  },
);

test("conflicting positive page mixes on a tied date stay unknown in both orders", () => {
  const groups = ["Product page,2", "No page,2"].map(value => ({
    report: "App Downloads Standard", processingDate: "2026-03-02", segments: [withPages([value])],
  }));
  for (const input of [groups, [...groups].reverse()]) {
    const row = parseAnalyticsGroups(input)["2026-03-01"];
    expect(row.downloads).toBe(2);
    expect(row.searchDownloadPages).toBeUndefined();
  }
});

test("tied deliveries retain only matching totals, sources and partitions", () => {
  const group = (csv: string) => ({
    report: "App Downloads Standard", processingDate: "2026-03-02", segments: [csv],
  });
  const search = group(withPages(["No page,2"]));
  const browse = group(withPages(["Product page,2"]).replace("App Store search", "App Store browse"));
  const update = group(pageHeader + "\n2026-03-01,Auto-update,App Store search,No page,5");
  const legacy = group("Date,Download Type,Counts\n2026-03-01,Auto-update,5");
  const day = (...groups: ReturnType<typeof group>[]) => parseAnalyticsGroups(groups)["2026-03-01"];
  for (const [a, b] of [[search, browse], [browse, search]]) {
    expect(day(a, b)).toMatchObject({ downloads: 2, bySource: {} });
    expect(day(a, b).searchDownloadPages).toBeUndefined();
  }
  expect(day(search, search).searchDownloadPages?.list).toBe(2);
  expect(day(update, legacy).searchDownloadPages).toBeUndefined();
  expect(day(legacy, update).searchDownloadPages).toBeUndefined();
  expect(day(update, update).searchDownloadPages?.list).toBe(0);
  const higher = group(withPages(["Product page,5"]));
  expect(day(higher, search, search).downloadsPending).toBe(true);
  expect(day(search, higher).downloadsPending).toBe(true);
  expect(day(search, { ...higher, processingDate: "9999-12-31" }).downloads).toBe(2);
});

test("counts only reported Search first downloads by page, across segments", () => {
  const rows = parseAnalyticsCsvs([
    withPages(["No page,5", "Product page,2", "Store sheet,1"]),
    [
      withPages(["Product page,9"]),
      "2026-03-01,Auto-update,App Store search,No page,11",
      "2026-03-01,First-time download,Web referrer,No page,3",
    ].join("\n"),
  ]);
  expect(rows["2026-03-01"].downloads).toBe(20);
  expect(rows["2026-03-01"].searchDownloadPages).toEqual({ list: 5, product: 11, other: 1 });
});

test("an incomplete page split or source never changes total downloads", () => {
  const part = withPages(["No page,3"]);
  for (const extra of [
    withPages([",2"]),
    "Date,Download Type,Source Type,Counts\n" + firstSearch + "2",
    pageHeader + "\n2026-03-01,First-time download,,Product page,2",
  ]) {
    const row = parseAnalyticsCsvs([part, extra])["2026-03-01"];
    expect(row.downloads).toBe(5);
    expect(row.searchDownloadPages).toBeUndefined();
  }
});

test("rolling replacements keep the exact split from the winning download instance", () => {
  const report = "App Downloads Standard";
  const days = parseAnalyticsGroups([
    { report, processingDate: "2026-03-02", segments: [withPages(["No page,2"])] },
    { report, processingDate: "2026-03-03", segments: [withPages(["Product page,2"])] },
    { report, processingDate: "2026-03-04", segments: [
      withPages(["No page,0"]) + "\n2026-03-03,Auto-update,App Store search,No page,8",
    ] },
    { report: "App Store Discovery and Engagement Standard", processingDate: "2026-03-04", segments: [
      "Date,Event,Source Type,Page Type,Counts\n2026-03-02,Page view,App Store search,Product page,5",
    ] },
  ]);
  expect(days["2026-03-01"].searchDownloadPages).toEqual({ list: 0, product: 2, other: 0 });
  expect(days["2026-03-02"].searchDownloadPages).toBeUndefined();
  expect(days["2026-03-03"].searchDownloadPages).toEqual({ list: 0, product: 0, other: 0 });
});

test("parseAnalyticsCsv handles long-format engagement CSV (impressions + page views)", () => {
  const days = parseAnalyticsCsv(engagementCsv);
  expect(days["2026-05-18"]).toMatchObject({
    day: "2026-05-18",
    impressions: 1600,
    pageViews: 390,
    downloads: 0,
    trafficBySource: {
      "App Store search": { impressions: 1200, pageViews: 300 },
      "App Store browse": { impressions: 400, pageViews: 90 },
    },
  });
  expect(days["2026-05-19"]).toMatchObject({
    day: "2026-05-19", impressions: 800, pageViews: 200, downloads: 0,
  });
});

test("parseAnalyticsCsv handles long-format downloads CSV (First-time only, splits bySource)", () => {
  const days = parseAnalyticsCsv(downloadsCsv);
  expect(days["2026-05-18"]).toMatchObject({
    day: "2026-05-18",
    downloads: 100,
    impressions: 0,
    pageViews: 0,
    bySource: { "App Store search": 80, "App Store browse": 20 },
  });
  expect(days["2026-05-19"].downloads).toBe(60);
});

test("parseAnalyticsCsvs merges multiple chunks into one AnalyticsDay per date", () => {
  const days = parseAnalyticsCsvs([engagementCsv, downloadsCsv]);
  expect(days["2026-05-18"]).toMatchObject({
    day: "2026-05-18",
    impressions: 1600,
    pageViews: 390,
    downloads: 100,
    bySource: { "App Store search": 80, "App Store browse": 20 },
  });
});

test("parseAnalyticsCsvs ignores empty chunks and unrecognized schemas", () => {
  const days = parseAnalyticsCsvs(["", "\n\n", "Date,Foo\n2026-05-18,1"]);
  expect(Object.keys(days)).toEqual([]);
});

test("ensureOngoingRequest creates when none exist", async () => {
  const create = vi.fn(async () => ({ id: "req1" }));
  const list = vi.fn(async () => []);
  const id = await ensureOngoingRequest("app1", list, create);
  expect(create).toHaveBeenCalledWith("app1");
  expect(id).toBe("req1");
});

test("ensureOngoingRequest reuses existing", async () => {
  const create = vi.fn();
  const list = vi.fn(async () => [{ id: "existing" }]);
  expect(await ensureOngoingRequest("app1", list, create as any)).toBe("existing");
  expect(create).not.toHaveBeenCalled();
});

// Apple's ONGOING DAILY analytics instances each restate a rolling window, so the SAME
// calendar date appears in several instances. Summing them double-counts (the real NetGuard
// bug: 2026-06-01 showed 26 = 13+13). Per report, each date must come from its newest instance.
const DL = "App Downloads Standard";
const ENG = "App Store Discovery and Engagement Standard";

test("Discovery confirms zero only for the event dates Apple reported", () => {
  const processingDate = "2026-06-05";
  const traffic = "Date,Counts,Event\n2026-06-02,0,Impression\n2026-06-03,0,Page view\n2026-06-04,8,Impression\n";
  const days = parseAnalyticsGroups([
    { report: ENG, processingDate, segments: [traffic] },
    { report: DL, processingDate, segments: [
      "Date,Counts,Download Type\n2026-06-01,2,First-time download\n2026-06-02,1,First-time download\n",
    ] },
  ]);
  expect(days["2026-06-01"].discoveryReported).toBeUndefined();
  expect(days["2026-06-02"]).toMatchObject({ discoveryReported: true, downloads: 1, impressions: 0, pageViews: 0 });
  expect(days["2026-06-03"]).toMatchObject({ discoveryReported: true, downloadsPending: true });
  expect(days["2026-06-04"].impressions).toBe(8);
  expect(parseAnalyticsCsv(traffic)["2026-06-02"].discoveryReported).toBe(true);
});

test("unrelated and malformed events cannot establish Discovery coverage", () => {
  const processingDate = "2026-06-05";
  const header = "Date,Counts,Event\n";
  const invalid = ["2026-06-01,2,Tap", "2026-06-01,0,Tap", "2026-06-31,0,Impression",
    "2026-06-01,,Impression", "2026-06-01,unknown,Page view", "2026-06-01,-1,Page view",
    "2026-06-01,0.2,Impression", "2026-06-01,0,Page view,extra", "2026-06-01,4x,Impression",
    '2026-06-01,0,"Impression', "2026-06-01,9007199254740992,Page view"];
  expect(parseAnalyticsGroups([
    { report: ENG, processingDate, segments: [
      header + invalid.join("\n"), "Date,Counts,Counts,Event\n2026-06-01,0,7,Page view",
    ] },
    { report: "Web Preview", processingDate, segments: [header + "2026-06-02,1,Page view"] },
  ])).toEqual({});
});

test("a malformed segment invalidates just its Discovery date for the entire instance", () => {
  const header = "Date,Counts,Event,Source Type\n";
  const segments = [
    header + "2026-06-01,3,Impression,App referrer\n2026-06-01,2,Page view,App referrer\n2026-06-02,4,Impression,App referrer",
    header + "2026-06-01,7,Impression,App referrer,extra",
  ];
  const previous = { report: ENG, processingDate: "2026-06-02", segments: [
    header + "2026-06-01,10,Impression,App Store search\n2026-06-01,2,Page view,App Store search",
  ] };
  const downloads = { report: DL, processingDate: "2026-06-03", segments: [
    "Date,Counts,Download Type\n2026-06-01,5,First-time download",
  ] };
  for (const order of [segments, [...segments].reverse()]) {
    const newest = { report: ENG, processingDate: "2026-06-03", segments: order };
    const days = parseAnalyticsGroups([newest, previous, downloads]);
    expect(days["2026-06-01"]).toMatchObject({ impressions: 10, pageViews: 2, downloads: 5 });
    expect(days["2026-06-01"].trafficBySource).toEqual({ "App Store search": { impressions: 10, pageViews: 2 } });
    expect(days["2026-06-02"].impressions).toBe(4);
    const onlyDownloads = parseAnalyticsGroups([downloads]);
    expect(parseAnalyticsGroups([newest, downloads])["2026-06-01"]).toEqual(onlyDownloads["2026-06-01"]);
    expect(onlyDownloads["2026-06-01"].downloadsProcessed).toBe(downloads.processingDate);
    expect(parseAnalyticsCsvs([...order, ...downloads.segments])["2026-06-01"]).toEqual({
      ...onlyDownloads["2026-06-01"], downloadsProcessed: undefined,
    });
  }
});

test.each(['0""', '"0"0', '1"2"'])("rejects malformed Discovery count %s across the date", (count) => {
  const csv = "Date,Counts,Event\n2026-06-01,3,Page view\n2026-06-01," + count + ",Impression";
  expect(parseAnalyticsCsv(csv)).toEqual({});
});

test.each([
  ["missing date column", "Counts,Event\n10,Impression", false],
  ["missing date value", "Date,Counts,Event\n,10,Impression", false],
  ["duplicate counts", "Date,Counts,Counts,Event\n2026-06-01,0,10,Impression", true],
  ["conflicting report type", "Date,Counts,Event,Download Type\n2026-06-01,10,Impression,", true],
  ["empty event", "Date,Counts,Event\n2026-06-01,10,   ", true],
  ["unsafe sum", "Date,Counts,Event\n2026-06-01,9007199254740991,Page view", true],
])("Discovery falls back to complete data for a segment with %s", (_, segment, dated) => {
  const header = "Date,Counts,Event\n";
  const newest = { report: ENG, processingDate: "2026-06-03", segments: [
    header + "2026-06-01,2,Page view\n2026-06-02,4,Impression", segment,
  ] };
  const previous = { report: ENG, processingDate: "2026-06-02", segments: [
    header + "2026-06-01,10,Impression\n2026-06-01,2,Page view",
  ] };
  const rows = parseAnalyticsGroups([newest, previous]);
  expect(rows["2026-06-01"]).toMatchObject({ impressions: 10, pageViews: 2 });
  expect(rows["2026-06-02"]?.impressions).toBe(dated ? 4 : undefined);
  expect(parseAnalyticsGroups([newest])["2026-06-01"]).toBeUndefined();
});

test("a header-only segment and unrelated events leave valid Discovery dates intact", () => {
  const header = "Date,Counts,Event\n";
  const segments = [header, header + "2026-06-01,2,Page view\n2026-06-01,8,Tap\n2026-06-02,2,Tap"];
  const days = parseAnalyticsGroups([{ report: ENG, processingDate: "2026-06-03", segments }]);
  expect(Object.keys(days)).toEqual(["2026-06-01"]);
  expect(days["2026-06-01"].pageViews).toBe(2);
});

test("keeps quoted TSV fields with escaped quotes, tabs and empty trailing columns", () => {
  const csv = '"Date"\t"Counts"\t"Event"\tApp Name\tSource Type\tSource Info\n' +
    '"2026-06-01"\t"1,200"\t"Impression"\t"Phone\t""demo"""\t"App Store search"\t\n' +
    '2026-06-02\t"0"\t"Page view"\t"Phone"\t\t';
  const days = parseAnalyticsCsv(csv);
  expect(days["2026-06-01"].trafficBySource).toEqual({ "App Store search": { impressions: 1200, pageViews: 0 } });
  expect(days["2026-06-02"]).toMatchObject({ discoveryReported: true, pageViews: 0 });
});

test("a rolling zero cannot hide a prior positive Discovery delivery", () => {
  const header = "Date,Counts,Event,Source Type\n2026-06-01,";
  const days = parseAnalyticsGroups([
    { report: ENG, processingDate: "2026-06-03", segments: [header + "0,Impression,App Store browse"] },
    { report: ENG, processingDate: "2026-06-02", segments: [header + "7,Impression,App Store search"] },
  ]);
  expect(days["2026-06-01"].impressions).toBe(7);
  expect(days["2026-06-01"].discoveryProcessed).toBe("2026-06-02");
  expect(days["2026-06-01"].trafficBySource).toEqual({ "App Store search": { impressions: 7, pageViews: 0 } });
});

test("conflicting Discovery pairs stay unresolved despite older positives or later rolling zeros", () => {
  const day = "2026-06-01";
  const report = (processingDate: string, count: number) => ({
    report: ENG, processingDate, segments: [`Date,Event,Counts,Source Type\n${day},Impression,${count},App Store browse`],
  });
  const earlier = report("2026-06-02", 9);
  const tied = [report("2026-06-03", 5), report("2026-06-03", 7)];
  for (const pair of [tied, [...tied].reverse()]) {
    const groups = [report("2026-05-31", 1), ...pair, earlier, report("9999-12-31", 2)];
    for (const reports of [pair, groups, [...groups, report("2026-06-04", 0)]]) {
      const unresolved = parseAnalyticsGroups(reports)[day];
      expect(unresolved).toMatchObject({ impressions: 0, pageViews: 0, discoveryProcessed: "2026-06-03", downloadsPending: true });
      expect(unresolved.discoveryReported).toBeUndefined();
      expect(unresolved.trafficBySource).toBeUndefined();
    }
    const downloads = (date: string) => ({
      report: DL, processingDate: "2026-06-05",
      segments: [`Date,Download Type,Counts\n${date},First-time download,3`],
    });
    expect(parseAnalyticsGroups([...pair, downloads("2026-06-02")])[day].downloadsPending).toBe(true);
    for (const reports of [[downloads(day), ...pair], [...pair, downloads(day)]]) {
      const observed = parseAnalyticsGroups(reports)[day];
      expect(observed.downloads).toBe(3);
      expect(observed.downloadsPending).toBeFalsy();
      expect(observed.discoveryReported).toBeUndefined();
    }
    const recovered = parseAnalyticsGroups([...groups, report("2026-06-04", 11)])[day];
    expect(recovered).toMatchObject({ impressions: 11, discoveryReported: true, discoveryProcessed: "2026-06-04" });
  }
  expect(parseAnalyticsGroups([report("2026-05-31", 1), report("2026-06-31", 2)])).toEqual({});
  expect(parseAnalyticsGroups([earlier, earlier])[day].impressions).toBe(9);
});

test("tied Discovery sources keep the agreed pair without inventing a split", () => {
  const groups = ["App referrer", "Web referrer"].map(source => ({
    report: ENG, processingDate: "2026-06-03", segments: [
      `Date,Event,Counts,Source Type\n2026-06-02,Page view,5,${source}`,
    ],
  }));
  for (const pair of [groups, [...groups].reverse()]) {
    const row = parseAnalyticsGroups(pair)["2026-06-02"];
    expect(row).toMatchObject({ impressions: 0, pageViews: 5, discoveryProcessed: "2026-06-03" });
    expect(row.trafficBySource).toBeUndefined();
  }
});

test("Discovery keeps all segments of the newest day and separates referral views from search", () => {
  const header = "Date,Counts,Event,Source Type,Source Info\n";
  const groups = [
    { report: ENG, processingDate: "2026-06-02", segments: [
      header + "2026-06-01,800,Impression,App Store browse,\n",
    ] },
    { report: ENG, processingDate: "2026-06-03", segments: [
      header + "2026-06-01,40,Impression,App Store search,\n2026-06-01,3,Page view,App referrer,unneeded\n",
      header + "2026-06-01,20,Impression,App Store search,\n2026-06-01,4,Page view,App Store search,\n",
    ] },
    { report: DL, processingDate: "2026-06-02", segments: [
      "Date,Counts,Download Type,Source Type\n2026-06-01,2,First-time download,Web referrer\n",
    ] },
  ];
  const expected = {
    impressions: 60, pageViews: 7, downloads: 2, bySource: { "Web referrer": 2 },
    trafficBySource: {
      "App Store search": { impressions: 60, pageViews: 4 },
      "App referrer": { impressions: 0, pageViews: 3 },
    },
  };
  for (const reports of [groups, [...groups].reverse()]) {
    const row = parseAnalyticsGroups(reports)["2026-06-01"];
    expect(row).toMatchObject(expected);
    expect(row.trafficBySource).toEqual(expected.trafficBySource);
    expect(JSON.stringify(row)).not.toContain("unneeded");
  }
});

test.each(["", "  ", "__proto__", "constructor", "toString", "unrecognized vendor"])(
  "missing or unrecognized source %j keeps totals and suppresses an incomplete traffic split",
  (source) => {
    const csv = "Date,Counts,Event,Source Type\n" +
      "2026-06-01,30,Impression,App Store search\n" +
      "2026-06-01,2,Page view," + source + "\n" +
      "2026-06-01,3,Page view,Web referrer\n";
    const day = parseAnalyticsCsvs([csv,
      "Date,Counts,Download Type,Source Type\n2026-06-01,4,First-time download," + source + "\n",
    ])["2026-06-01"];
    expect(day).toMatchObject({ impressions: 30, pageViews: 5, downloads: 4 });
    expect(day.trafficBySource).toBeUndefined();
    expect(Object.keys(day.bySource)).toEqual([]);
    expect(({} as { pageViews?: number }).pageViews).toBeUndefined();
  },
);

test("page views include product and developer pages for each source", () => {
  const csv = [
    "Date,Counts,Event,Source Type,Page Type",
    "2026-06-01,2,Page view,App Store browse,Product page",
    "2026-06-01,1,Page view,App Store browse,Developer page",
    "2026-06-01,8,Impression,App Store browse,Product page",
  ].join("\n");
  expect(parseAnalyticsCsvs([csv])["2026-06-01"]).toMatchObject({
    impressions: 8, pageViews: 3,
    trafficBySource: { "App Store browse": { impressions: 8, pageViews: 3 } },
  });
});

test("a missing Source Type column cannot imply zero views from referrals", () => {
  const day = parseAnalyticsCsvs([
    "Date,Counts,Event\n2026-06-01,7,Page view\n",
    "Date,Counts,Event,Source Type\n2026-06-01,4,Impression,App Store browse\n",
  ])["2026-06-01"];
  expect(day).toMatchObject({ pageViews: 7, impressions: 4 });
  expect(day.trafficBySource).toBeUndefined();
});

test("cached traffic needs safe categories and exact integer counts for both metrics", () => {
  const search = { impressions: 12, pageViews: 4 };
  const row = { ...search, trafficBySource: { "App Store search": search } };
  expect(reconciledTraffic(row)).toEqual(row.trafficBySource);
  expect(reconciledTraffic({ ...row, impressions: 15 })).toBeUndefined();
  expect(reconciledTraffic({ ...row, pageViews: 3 })).toBeUndefined();
  expect(reconciledTraffic({ ...row, trafficBySource: { ["__proto__"]: search } })).toBeUndefined();
  for (const n of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    const bad = { impressions: n, pageViews: 4 };
    expect(reconciledTraffic({ ...bad, trafficBySource: { "App referrer": bad } })).toBeUndefined();
  }
});

test("parseAnalyticsGroups dedupes overlapping daily instances (newest wins per date)", () => {
  const days = parseAnalyticsGroups([
    { report: DL, processingDate: "2026-06-03", segments: [
      "Date,Counts,Download Type,Source Type\n2026-06-02,35,First-time download,App Store search\n2026-06-01,13,First-time download,App Store search\n",
    ] },
    { report: DL, processingDate: "2026-06-02", segments: [
      "Date,Counts,Download Type,Source Type\n2026-06-01,13,First-time download,App Store search\n",
    ] },
  ]);
  expect(days["2026-06-01"].downloads).toBe(13); // not 26
  expect(days["2026-06-02"].downloads).toBe(35);
});

test("parseAnalyticsGroups sums multiple segments within a single instance", () => {
  const days = parseAnalyticsGroups([
    { report: DL, processingDate: "2026-06-03", segments: [
      "Date,Counts,Download Type,Source Type\n2026-06-01,8,First-time download,App referrer\n",
      "Date,Counts,Download Type,Source Type\n2026-06-01,5,First-time download,App Store search\n",
    ] },
  ]);
  expect(days["2026-06-01"].downloads).toBe(13);
  expect(days["2026-06-01"].bySource).toEqual({ "App referrer": 8, "App Store search": 5 });
});

test("a Discovery row alone cannot confirm a new zero-download day", () => {
  const engagement = { report: ENG, processingDate: "2026-06-03", segments: ["Date,Counts,Event\n2026-06-02,40,Impression\n"] };
  expect(parseAnalyticsGroups([engagement])["2026-06-02"].downloadsPending).toBe(true);
  const downloads = { report: DL, processingDate: "2026-06-03", segments: ["Date,Counts,Download Type\n2026-06-02,1,Redownload\n"] };
  expect(parseAnalyticsGroups([engagement, downloads])["2026-06-02"].downloadsPending).toBeFalsy();
});

test("only safe integer downloads establish coverage, including a reported zero", () => {
  const header = "Date,Counts,Download Type\n";
  const current = { report: DL, processingDate: "2026-06-04", segments: [
    header + "2026-06-01,0,First-time download\n2026-06-02,2.5,First-time download\n2026-06-03,-3,First-time download",
  ] };
  const days = parseAnalyticsGroups([current]);
  expect(Object.keys(days)).toEqual(["2026-06-01"]);
  expect(days["2026-06-01"].downloads).toBe(0);
  expect(days["2026-06-01"].downloadsPending).toBeFalsy();
  const earlier = { report: DL, processingDate: "2026-06-02", segments: [header + "2026-06-01,2,First-time download"] };
  expect(parseAnalyticsGroups([current, earlier])["2026-06-01"].downloads).toBe(2);
});

test.each([
  ["trailing space", "Date,Counts,Download Type\n2026-06-01,7 ,First-time download"],
  ["unsafe sum", "Date,Counts,Download Type\n2026-06-01,9007199254740991,First-time download"],
  ["duplicate counts", "Date,Counts,Counts,Download Type\n2026-06-01,0,9,First-time download"],
  ["conflicting columns", "Date,Counts,Download Type,Event\n2026-06-01,0,First-time download,Impression"],
  ["extra field", "Date,Counts,Download Type\n2026-06-01,0,First-time download,extra"],
  ["empty type", "Date,Counts,Download Type\n2026-06-01,7,"],
])("a download segment with %s cannot replace a complete day or confirm zero", (_, segment) => {
  const header = "Date,Counts,Download Type,Source Type\n";
  const previous = { report: DL, processingDate: "2026-06-02", segments: [
    header + "2026-06-01,10,First-time download,App Store search",
  ] };
  const valid = header + "2026-06-01,3,First-time download,App referrer\n2026-06-02,4,First-time download,App referrer";
  const traffic = { report: ENG, processingDate: "2026-06-03", segments: ["Date,Counts,Event\n2026-06-01,2,Page view"] };
  for (const segments of [[valid, segment], [segment, valid]]) {
    const newest = { report: DL, processingDate: "2026-06-03", segments };
    const days = parseAnalyticsGroups([traffic, newest, previous]);
    expect(days["2026-06-01"]).toMatchObject({ downloads: 10, pageViews: 2 });
    expect(days["2026-06-01"].bySource).toEqual({ "App Store search": 10 });
    expect(days["2026-06-02"].downloads).toBe(4);
    expect(parseAnalyticsGroups([newest, traffic])["2026-06-01"])
      .toMatchObject({ downloadsPending: true, downloads: 0, pageViews: 2, bySource: {} });
  }
});

test("an undated download segment invalidates only its named delivery", () => {
  const header = "Date,Counts,Download Type\n";
  const newest = { report: DL, processingDate: "2026-06-03", segments: [
    header + "2026-06-01,3,First-time download", "Counts,Download Type\n7,First-time download",
  ] };
  const previous = { report: DL, processingDate: "2026-06-02", segments: [
    header, header + "2026-06-01,10,First-time download",
  ] };
  expect(parseAnalyticsGroups([newest, previous])["2026-06-01"].downloads).toBe(10);
  expect(parseAnalyticsGroups([newest])).toEqual({});
});

test("parseAnalyticsGroups merges downloads + engagement reports for the same date", () => {
  const days = parseAnalyticsGroups([
    { report: DL, processingDate: "2026-06-03", segments: [
      "Date,Counts,Download Type\n2026-06-01,13,First-time download\n",
    ] },
    { report: ENG, processingDate: "2026-06-03", segments: [
      "Date,Counts,Event\n2026-06-01,100,Impression\n2026-06-01,40,Page view\n",
    ] },
  ]);
  expect(days["2026-06-01"]).toMatchObject({ downloads: 13, impressions: 100, pageViews: 40 });
});
