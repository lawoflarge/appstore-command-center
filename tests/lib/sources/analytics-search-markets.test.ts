import { expect, test } from "vitest";
import {
  mergeDownloads, parseAnalyticsCsvs, parseAnalyticsGroups, reportedSearchDownloadPagesByCountry,
  reportedSearchDownloads, reportedSearchMarkets,
} from "@/lib/sources/analytics";

const day = "2026-06-02";
const discovery = "App Store Discovery and Engagement Standard";
const downloads = "App Downloads Standard";
function group(report: string, rows: string[], processingDate = "2026-06-03") {
  const type = report === discovery ? "Event" : "Download Type";
  const header = `Date,${type},Counts,Source Type,Territory,Page Type,Source Info`;
  return { report, processingDate, segments: rows.map(r => `${header}\n${day},${r},ignored`) };
}
const impressions = (code: string) => `Impression,15,App Store search,${code},`;
const product = (code: string) => `Page view,3,App Store search,${code},Product page`;
const firsts = (code: string) => `First-time download,2,App Store search,${code},No page`;
const us = { impressions: 15, pageViews: 3, productViews: 3 };

test("Search keeps the product subset and first downloads separate across segments", () => {
  const reports = [
    group(discovery, [
      impressions("US"), product("US"), "Page view,2,App Store search,US,Developer page",
      "Page view,1,App Store search,DE,Store sheet", "Tap,60,App Store search,DE,Product page",
      "Impression,9,App Store browse,GB,", "Page view,6,App referrer,,Product page",
      "Impression,0,App Store search,CA,",
    ]),
    group(downloads, [
      firsts("US"), "First-time download,1,App Store search,US,Product page", firsts("DE"),
      "Auto-update,11,App Store search,,", "Restore,12,App Store search,,",
      "Redownload,6,App Store search,JP,", "First-time download,4,Web referrer,,Product page",
    ]),
  ];
  for (const row of [parseAnalyticsGroups(reports)[day], parseAnalyticsCsvs(reports.flatMap(g => g.segments))[day]]) {
    expect(row).toMatchObject({
      impressions: 24, pageViews: 12, downloads: 9,
      searchDownloadPages: { list: 4, product: 1, other: 0 },
      bySource: { "App Store search": 5, "Web referrer": 4 },
    });
    expect(row.searchDiscoveryByCountry).toEqual({
      US: { impressions: 15, pageViews: 5, productViews: 3 },
      DE: { impressions: 0, pageViews: 1, productViews: 0 },
    });
    expect(row.searchDownloadsByCountry).toEqual({ US: 3, DE: 2 });
    expect(row.searchDownloadPagesByCountry).toEqual({
      US: { list: 2, product: 1, other: 0 }, DE: { list: 2, product: 0, other: 0 },
    });
    expect(reportedSearchMarkets(row)).toEqual(row.searchDiscoveryByCountry);
    expect(reportedSearchDownloads(row)).toEqual(row.searchDownloadsByCountry);
    expect(JSON.stringify(row)).not.toContain("ignored");
  }
});

test.each(["", "us", "U", "USA", "US ", " U", "U1", "__proto__", "constructor"])(
  "damaged Search territory %j withholds only the country detail across segments", code => {
    const row = parseAnalyticsGroups([
      group(discovery, [impressions("US"), product(code), product("GB")]),
      group(downloads, [firsts(code), firsts("US")]),
    ])[day];
    expect(row.trafficBySource).toEqual({ "App Store search": { impressions: 15, pageViews: 6 } });
    expect(row.bySource).toEqual({ "App Store search": 4 });
    expect(row.searchDownloadPages?.list).toBe(4);
    expect(row.searchDiscoveryByCountry).toBeNull();
    expect(row.searchDownloadsByCountry).toBeNull();
    expect(reportedSearchMarkets(row)).toBeUndefined();
    expect(reportedSearchDownloads(row)).toBeUndefined();
  },
);

test("a missing Search page type leaves product views unknown and first downloads intact", () => {
  const row = parseAnalyticsGroups([
    group(discovery, [impressions("US"), "Page view,3,App Store search,US, "]),
    group(downloads, ["First-time download,2,App Store search,US,"]),
  ])[day];
  expect(row.pageViews).toBe(3);
  expect(row.searchDiscoveryByCountry).toBeNull();
  expect(row.searchDownloadPages).toBeUndefined();
  expect(reportedSearchDownloads(row)).toEqual({ US: 2 });
});

test("Search absence is zero only with coverage for that report", () => {
  const traffic = group(discovery, ["Page view,3,App Store browse,,Product page"]);
  const updates = group(downloads, ["Manual update,4,App Store search,,"]);
  const discoveryOnly = parseAnalyticsGroups([traffic])[day];
  const downloadsOnly = parseAnalyticsGroups([updates])[day];
  expect(reportedSearchDownloads(discoveryOnly)).toBeUndefined();
  expect(reportedSearchMarkets(discoveryOnly)).toEqual({});
  expect(reportedSearchMarkets(downloadsOnly)).toBeUndefined();
  expect(reportedSearchDownloads(downloadsOnly)).toEqual({});
  expect(reportedSearchDownloads({ ...downloadsOnly, downloadsProcessed: undefined })).toBeUndefined();
  for (const downloadsProcessed of ["invalid", "2026-06-01"]) {
    expect(reportedSearchDownloads({ ...downloadsOnly, downloadsProcessed })).toBeUndefined();
  }
  expect(reportedSearchMarkets(parseAnalyticsGroups([group(discovery, ["Impression,0,App Store search,,"])])[day])).toEqual({});
  expect(reportedSearchDownloads(parseAnalyticsGroups([group(downloads, ["First-time download,1,App Store browse,,"])])[day])).toEqual({});
  expect(JSON.stringify([discoveryOnly, downloadsOnly])).not.toContain("ByCountry");
  expect(discoveryOnly).not.toHaveProperty("searchDiscoveryByCountry");
  expect(downloadsOnly).not.toHaveProperty("searchDownloadsByCountry");
});

test("legacy reports without Territory keep no country fields and mixed segments cannot fake a complete partition", () => {
  const legacy = [
    `Date,Event,Counts,Source Type\n${day},Impression,15,App Store search`,
    `Date,Download Type,Counts,Source Type\n${day},First-time download,2,App Store search`,
  ];
  const old = parseAnalyticsCsvs(legacy)[day];
  expect(JSON.stringify(old)).not.toContain("ByCountry");
  expect(reportedSearchMarkets(old)).toBeUndefined();
  expect(reportedSearchDownloads(old)).toBeUndefined();
  const mixed = parseAnalyticsCsvs([...legacy, ...group(discovery, [product("US")]).segments,
    ...group(downloads, [firsts("US")]).segments])[day];
  expect(mixed.searchDiscoveryByCountry).toBeNull();
  expect(mixed.searchDownloadsByCountry).toBeNull();
});

test("each country breakdown follows its own newest positive delivery without borrowing from older dates", () => {
  const reports = [
    group(discovery, [impressions("US"), product("US")]), group(downloads, [firsts("US")]),
    group(discovery, [impressions("DE")], "2026-06-05"), group(downloads, [firsts("JP")], "2026-06-04"),
    group(discovery, ["Impression,0,App Store search,FR,"], "2026-06-06"),
    group(downloads, ["Auto-update,15,App Store search,FR,"], "2026-06-06"),
  ];
  for (const order of [reports, [...reports].reverse()]) {
    const row = parseAnalyticsGroups(order)[day];
    expect(reportedSearchMarkets(row)).toEqual({ DE: { impressions: 15, pageViews: 0, productViews: 0 } });
    expect(reportedSearchDownloads(row)).toEqual({ JP: 2 });
    expect(row.discoveryProcessed).toBe("2026-06-05");
    expect(row.downloadsProcessed).toBe("2026-06-04");
  }
});

test("same-date conflicts survive repeated deliveries while changes to segment order are harmless", () => {
  const views = group(discovery, [impressions("US"), product("DE")]);
  const first = group(downloads, [firsts("DE"), firsts("US")]);
  const reversed = [views, first].map(g => ({ ...g, segments: [...g.segments].reverse() }));
  const agreed = parseAnalyticsGroups([views, first, ...reversed])[day];
  expect(reportedSearchMarkets(agreed)?.DE.productViews).toBe(3);
  expect(reportedSearchDownloads(agreed)).toEqual({ DE: 2, US: 2 });
  const competing = [group(discovery, [impressions("DE"), product("US")]), group(downloads, [firsts("US"), firsts("US")])];
  for (const order of [[views, first, ...competing, ...reversed], [...competing, views, first, ...competing]]) {
    const row = parseAnalyticsGroups(order)[day];
    expect(row).toMatchObject({
      impressions: 15, pageViews: 3, downloads: 4, searchDownloadPages: { list: 4, product: 0, other: 0 },
      searchDiscoveryByCountry: null, searchDownloadsByCountry: null,
    });
  }
});

test("cached markets require safe partitions of fully reconciled sources", () => {
  const row = parseAnalyticsGroups([group(discovery, [impressions("US"), product("US")]), group(downloads, [firsts("US")])])[day];
  expect(reportedSearchMarkets({ ...row, pageViews: 4 })).toBeUndefined();
  expect(reportedSearchDownloads({ ...row, downloads: 3 })).toBeUndefined();
  expect(reportedSearchDownloads({ ...row, downloadsPending: true })).toBeUndefined();
  for (const invalid of [null, [], 4, { us }, { ["__proto__"]: us }, { US: { ...us, pageViews: 4 } },
    { US: { ...us, impressions: 6 } }, { US: { ...us, productViews: 4 } }, { US: { ...us, productViews: -1 } },
    { US: { ...us, productViews: 0.3 } }, { US: { ...us, productViews: Number.MAX_SAFE_INTEGER + 1 } },
    { US: { ...us, extra: "unwanted" } }, { US: null }]) {
    expect(reportedSearchMarkets({ ...row, searchDiscoveryByCountry: invalid as typeof row.searchDiscoveryByCountry })).toBeUndefined();
  }
  for (const invalid of [null, [], 4, { us: 2 }, { ["__proto__"]: 2 }, { US: 1 }, { US: 1.5, DE: 0.5 },
    { US: 3, DE: -1 }, { US: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(reportedSearchDownloads({ ...row, searchDownloadsByCountry: invalid as typeof row.searchDownloadsByCountry })).toBeUndefined();
  }
});

test("Search firsts use the country and page on the same row, including other pages", () => {
  const segments = group(downloads, [
    firsts("DE"), "First-time download,1,App Store search,DE,Store sheet",
    "First-time download,5,App Store search,US,Product page", "Auto-update,11,App Store search,US,Product page",
    "First-time download,4,App Store browse,US,No page",
  ]);
  const row = parseAnalyticsGroups([segments])[day];
  expect(reportedSearchDownloadPagesByCountry(row)).toEqual({
    DE: { list: 2, product: 0, other: 1 }, US: { list: 0, product: 5, other: 0 },
  });
  const updates = parseAnalyticsGroups([group(downloads, ["Auto-update,2,App Store search,US,No page"])])[day];
  expect(reportedSearchDownloadPagesByCountry(updates)).toEqual({});
  expect(reportedSearchDownloadPagesByCountry({ ...updates, downloadsProcessed: undefined })).toBeUndefined();
  expect(reportedSearchDownloadPagesByCountry({ ...row, downloadsPending: true })).toBeUndefined();
  for (const extra of [
    "Date,Download Type,Counts,Source Type,Territory\n" + day + ",First-time download,2,App Store search,DE",
    "Date,Download Type,Counts,Source Type,Page Type\n" + day + ",First-time download,2,App Store search,No page",
    ...group(downloads, [firsts(""), "First-time download,2,App Store search,US,"]).segments,
  ]) {
    const mixed = parseAnalyticsCsvs([...segments.segments, extra])[day];
    expect(mixed.downloads).toBe(14);
    expect(reportedSearchDownloadPagesByCountry(mixed)).toBeUndefined();
  }
});

test("matching margins cannot settle a tied country and page conflict even on replay", () => {
  const a = group(downloads, [firsts("US"), "First-time download,2,App Store search,DE,Product page"]);
  const b = group(downloads, [firsts("DE"), "First-time download,2,App Store search,US,Product page"]);
  const first = parseAnalyticsGroups([a])[day];
  const legacy = { ...first, searchDownloadPagesByCountry: undefined };
  expect(reportedSearchDownloadPagesByCountry(legacy)).toBeUndefined();
  for (const [left, right] of [[first, legacy], [legacy, first]]) {
    expect(mergeDownloads(left, right).searchDownloadPagesByCountry).toEqual(first.searchDownloadPagesByCountry);
  }
  for (const order of [[a, b], [b, a, b]]) {
    const row = parseAnalyticsGroups(order)[day];
    expect(row.searchDownloadsByCountry).toEqual({ DE: 2, US: 2 });
    expect(row.searchDownloadPages).toEqual({ list: 2, product: 2, other: 0 });
    expect(row.searchDownloadPagesByCountry).toBeNull();
    expect(mergeDownloads(JSON.parse(JSON.stringify(row)), first).searchDownloadPagesByCountry).toBeNull();
    const newer = { ...first, downloadsProcessed: "2026-06-05" };
    expect(mergeDownloads(row, newer).searchDownloadPagesByCountry).toEqual(first.searchDownloadPagesByCountry);
    expect(mergeDownloads(first, { ...newer, searchDownloadPagesByCountry: undefined }).searchDownloadPagesByCountry).toBeUndefined();
  }
});

test("invalid country by page fields never leak or replace usable marginal totals", () => {
  const row = parseAnalyticsGroups([group(downloads, [firsts("US")])])[day];
  const us = { list: 2, product: 0, other: 0 };
  for (const invalid of [null, [], 4, {}, { us }, { ["__proto__"]: us }, { US: { ...us, list: 1, other: 1 } },
    { US: { ...us, list: 1 }, FR: { ...us, list: 1 } }, { US: us, DE: { ...us, list: 0 } },
    { US: { ...us, list: 3, other: -1 } }, { US: { ...us, list: 1.5, product: 0.5 } },
    { US: { ...us, extra: "unwanted" } }, { US: null }, { US: { ...us, list: Number.MAX_SAFE_INTEGER + 1 } }]) {
    const damaged = { ...row, searchDownloadPagesByCountry: invalid as typeof row.searchDownloadPagesByCountry };
    expect(reportedSearchDownloadPagesByCountry(damaged)).toBeUndefined();
    expect(reportedSearchDownloads(damaged)).toEqual({ US: 2 });
  }
});
