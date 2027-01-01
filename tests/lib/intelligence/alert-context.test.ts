import { expect, test } from "vitest";
import { addDays } from "@/lib/dates";
import { currentInsights, readInsights } from "@/lib/intelligence/current";
import { buildActionItems } from "@/lib/intelligence/actions";
import { detectAnomalies } from "@/lib/intelligence/anomaly";
import { weekdayImpact } from "@/lib/intelligence/weekday-impact";
import { sourceNote } from "@/lib/intelligence/alert-context";
import { diagnoseFunnel, funnelWeeks } from "@/lib/intelligence/funnel";
import type { Insights } from "@/lib/intelligence/engine";
import type { SearchMarkets } from "@/lib/intelligence/search-markets";
import type { AnalyticsDay } from "@/lib/store/paths";

const snapshot = "2026-07-07";

function traffic(): AnalyticsDay[] {
  return Array.from({ length: 14 }, (_, i) => {
    const initial = i < 7;
    const search = initial ? 95 : 190;
    const referrals = initial ? 8 : 3;
    return {
      day: addDays(snapshot, i - 16), impressions: search + 5, pageViews: 30,
      downloads: referrals + 2, sessions: 0, activeDevices: 0, crashes: 0, deletions: 0,
      bySource: { "App referrer": referrals, "App Store search": 2 },
      trafficBySource: {
        "App Store search": { impressions: search, pageViews: 4 },
        "App Store browse": { impressions: 5, pageViews: 1 },
        "App referrer": { impressions: 0, pageViews: 25 },
      },
    };
  });
}
function report() {
  const { funnelToday, funnelBaseline } = funnelWeeks(traffic(), snapshot);
  return diagnoseFunnel(funnelToday, funnelBaseline, "2026-07-04");
}

test("a referral loss is visible even as search impressions rise", () => {
  const message = sourceNote(traffic(), snapshot, report());
  expect(message).toContain("App referrals 56 → 21");
  expect(message).toContain("Search impressions 665 → 1,330");
  expect(message).toContain("Views 210 → 210");
  expect(message).not.toMatch(/conversion|caused|likely/i);
});

test("omit incomplete breakdowns and do not attach newer data to an older alert", () => {
  const rows = traffic();
  delete rows[0].trafficBySource;
  expect(sourceNote(rows, snapshot, report())).toContain("App referrals");
  expect(sourceNote(rows, snapshot, report())).not.toContain("Search impressions");
  rows[2].bySource = {};
  expect(sourceNote(rows, snapshot, report())).not.toContain("App referrals");
  rows[3].pageViews += 1;
  expect(sourceNote(rows, snapshot, report())).toBeUndefined();
  expect(sourceNote(traffic().slice(1), snapshot, report())).toBeUndefined();
  expect(sourceNote(traffic(), "2026-07-08", report())).toBeUndefined();
});

test("saved alerts get evidence from the right months without changing the saved snapshot", async () => {
  const saved: Insights = { generatedAt: snapshot, apps: { "12": {
    name: "Example", opportunities: [], forecast: { soFar: 42, projected: 60, band: { low: 25, high: 85 } },
    anomaly: { appId: "12", day: "2026-07-01", value: 20, baseline: 46, metric: "downloads",
      direction: "drop", z: -4, nearRelease: false, cause: "No release nearby" },
    funnel: report(),
  } } };
  const lookup = new Map<string, unknown>([
    ["data/insights.json", saved],
    ["data/12/ratings/2026-06.json", [{ day: "2026-06-30", release: { date: "2026-06-30", version: "2.3" } }]],
    ["data/12/ratings/2026-07.json", [{ day: "2026-07-03", release: { date: "2026-07-02", version: "2.4" } }]],
    ["data/12/analytics/2026-06.json", traffic()],
    ["data/12/analytics/2026-07.json", traffic()],
  ]);
  const reader = { readJson: async <T>(key: string, fallback: T) =>
    (lookup.get(key) as T | undefined) ?? fallback };
  const enriched = await readInsights(reader, { apps: {} });
  const actions = buildActionItems(enriched);
  expect(actions[0].detail).toContain("2.3 release");
  expect(actions[0].detail).not.toContain("2.4");
  expect(actions[1].detail).toContain("App referrals 56 → 21");
  expect(saved.apps["12"].funnel.message).not.toContain("App referrals");
  expect(saved.apps["12"].anomaly?.nearRelease).toBe(false);
  const hidden = currentInsights(saved, { apps: { "12": { hidden: true, archived: false, keywords: [] } } });
  expect(hidden.apps).toEqual({});
});

test("zero downloads cannot hide a change to both traffic totals", () => {
  const rows = traffic();
  for (const row of rows.slice(7)) {
    row.downloads = 0;
    row.downloadsProcessed = row.day;
    row.bySource = {};
  }
  const { funnelToday, funnelBaseline } = funnelWeeks(rows, snapshot);
  const old = diagnoseFunnel(funnelToday, funnelBaseline, "2026-07-04");
  expect(old.leak).toBe("pageView_to_install");
  expect(sourceNote(rows, snapshot, old)).toContain("Views 210 → 210");
  for (const row of rows.slice(7)) {
    row.pageViews *= 2;
    row.impressions *= 2;
  }
  expect(sourceNote(rows, snapshot, old)).toBeUndefined();
  delete old.comparison!.traffic;
  expect(sourceNote(rows, snapshot, old)).toBeUndefined();
});

test("optional read failures and a release before transfer leave the original alert usable", async () => {
  const release = { date: "2026-06-20", version: "3.1" };
  const saved: Insights = { generatedAt: snapshot, apps: { "12": {
    name: "Example", countFrom: "2026-06-21", opportunities: [],
    forecast: { soFar: 42, projected: 60, band: { low: 25, high: 85 } },
    anomaly: { appId: "12", day: "2026-06-21", value: 20, baseline: 46, metric: "downloads",
      direction: "drop", z: -4, nearRelease: true, cause: "A previous release", release },
    funnel: report(),
  } } };
  const reader = { readJson: async <T>(key: string) => {
    if (key === "data/insights.json") return saved as T;
    throw new Error("unavailable");
  } };
  const seen = await readInsights(reader, {
    apps: { "12": { hidden: false, archived: false, keywords: [], countFrom: "2026-06-21" } },
  });
  const app = seen.apps["12"];
  expect(app.anomaly?.nearRelease).toBe(false);
  expect(app.anomaly?.release).toBeUndefined();
  expect(app.funnel).toEqual(saved.apps["12"].funnel);
  expect(buildActionItems(seen)).toHaveLength(2);
});

function searchRows() {
  return traffic().map((row, i) => {
    const list = i < 7 ? 3 : 1;
    return {
      ...row, downloadsProcessed: row.day, downloads: list + 1,
      bySource: { "App Store search": list + 1 },
      searchDownloadPages: { list, product: 1, other: 0 },
    };
  });
}
function readSnapshot(rows: AnalyticsDay[], saved = rows, searchMarkets?: SearchMarkets) {
  const { funnelToday, funnelBaseline, weekdayPairs } = funnelWeeks(saved, snapshot);
  const funnel = diagnoseFunnel(funnelToday, funnelBaseline, "2026-07-04");
  const data = { generatedAt: snapshot, apps: { "12": {
    name: "Example", opportunities: [], forecast: { soFar: 42, projected: 60 },
    anomaly: { appId: "12", day: "2026-07-04", value: 2, baseline: 1, metric: "downloads",
      direction: "spike", z: 4, nearRelease: false, cause: "No release nearby" },
    funnel, weekdayPairs, searchMarkets,
  } } };
  const reader = { readJson: async <T>(key: string, fallback: T) =>
    (key === "data/insights.json" ? data : key.includes("/analytics/") ? rows : fallback) as T };
  return readInsights(reader, { apps: {} });
}
function snapshotFor(rows: AnalyticsDay[], saved = rows) {
  return readSnapshot(rows, saved).then(buildActionItems);
}

test("dated corrections replace the weekly alert, weekday totals and storefronts together", async () => {
  const saved: AnalyticsDay[] = traffic().map((row, i) => {
    const prior = i < 7;
    const downloads = prior || i === 7 ? 3 : 2;
    const impressions = prior ? 70 + Number(i === 0) : 83 + Number(i < 11);
    const pageViews = prior ? 6 + Number(i < 5) : 7 + Number(i < 9);
    return { ...row, downloads, impressions, pageViews, downloadsProcessed: row.day, discoveryProcessed: row.day,
      bySource: { "App Store search": downloads },
      trafficBySource: { "App Store search": { impressions, pageViews } },
      searchDownloadsByCountry: { US: downloads },
      searchDiscoveryByCountry: { US: { impressions, pageViews, productViews: pageViews } },
    };
  });
  const original = (await readSnapshot(saved)).apps["12"];
  expect(original.funnel.leak).toBe("pageView_to_install");
  expect(original.funnel.message).toContain("21 to 15");
  const rows = structuredClone(saved);
  const read = () => readSnapshot(rows, saved, original.searchMarkets);
  for (const downloads of [1, 8]) {
    rows[13] = { ...rows[13], downloads, downloadsProcessed: snapshot,
      bySource: { "App Store search": downloads }, searchDownloadsByCountry: { US: downloads } };
    const result = await read();
    const app = result.apps["12"];
    expect(app.funnel.message).toContain(`21 to ${13 + downloads}`);
    expect(app.funnel.leak).toBe(downloads === 1 ? "pageView_to_install" : "none");
    expect(weekdayImpact(result)).toMatchObject({ pairs: 7, prior: 21, current: 13 + downloads });
    expect(app.searchMarkets?.rows[0].downloads).toEqual([21, 13 + downloads]);
    expect(sourceNote(rows, snapshot, original.funnel)).toBeUndefined();
  }
  expect(buildActionItems(await read()).some(item => item.kind === "funnel_pvd")).toBe(false);
  expect(original.funnel.message).toContain("21 to 15");
});

test("a traffic correction clears a views alert only with two complete, dated weeks", async () => {
  const saved = traffic().map(r => ({ ...r, impressions: 100, pageViews: r.downloads * 3,
    trafficBySource: undefined, downloadsProcessed: r.day, discoveryProcessed: r.day }));
  expect((await snapshotFor(saved))[0].kind).toBe("funnel_ipv");
  const rows: AnalyticsDay[] = saved.map((r, i) => ({ ...r, impressions: i < 7 ? 100 : 50 }));
  for (const partial of [rows.slice(1), [...rows, rows[1]],
    ...[{ downloadsProcessed: undefined }, { discoveryProcessed: undefined }, { downloadsPending: true as const },
      { discoveryProcessed: addDays(snapshot, 1) }, { pageViews: -1 }, { downloads: NaN }].map(patch =>
      rows.map((r, i) => i === 4 ? { ...r, ...patch } : r))]) {
    expect((await snapshotFor(partial, saved))[0].kind).toBe("funnel_ipv");
  }
  expect((await snapshotFor(rows, saved)).some(item => item.kind === "funnel_ipv")).toBe(false);
});

test("a January read replays a corrected December alert only against its verified weekday history", async () => {
  const day = "2026-12-30", generatedAt = "2027-01-01";
  const series = [1, 2, 2, 3, 0].map((value, i) => ({ day: addDays(day, (i - 4) * 7), value }));
  const anomaly = detectAnomalies({ day, series, metric: "downloads", appId: "12", releases: [] });
  expect(anomaly?.direction).toBe("drop");
  const saved = { generatedAt, apps: { "12": {
    name: "Example", opportunities: [], anomaly, funnel: diagnoseFunnel(null, null, day),
  } } };
  const rows = series.map(({ day, value }, i) => ({
    ...traffic()[i], day, downloads: value, downloadsProcessed: day, bySource: { "App Store search": value },
  }));
  const revised = { ...rows[4], downloads: 1, downloadsProcessed: generatedAt, bySource: { "App Store search": 1 } };
  const read = (file: AnalyticsDay[], fail = false) => readInsights({
    readJson: async <T>(key: string, fallback: T) => {
      if (fail && key.endsWith("/analytics/2026-11.json")) throw Error("offline");
      return (key === "data/insights.json" ? saved : key.includes("/analytics/") ? file : fallback) as T;
    },
  }, { apps: {} });
  const corrected = [...rows.slice(0, -1), revised];
  expect(buildActionItems(await read(corrected))).toEqual([]);
  const high = { ...revised, downloads: 5, bySource: { "App Store search": 5 } };
  const [spike] = buildActionItems(await read([...rows.slice(0, -1), high]));
  expect(spike.kind).toBe("anomaly_spike");
  expect(spike.detail).toContain("2026-12-30 had 5 first downloads");
  expect(spike.detail).toContain("Search 2 → 5");
  expect(buildActionItems(await read(corrected, true))[0].kind).toBe("anomaly_drop");
  for (const partial of [corrected.slice(1), [...corrected, rows[1]], [...rows, revised],
    [...corrected, { ...rows[1], downloadsProcessed: "2027-01-02" }],
    [{ ...rows[0], downloadsProcessed: undefined }, ...corrected.slice(1)],
    ...[{ downloadsProcessed: undefined }, { downloadsPending: true as const }, { downloadsProcessed: "2027-01-02" }]
      .map(patch => [...rows.slice(0, -1), { ...revised, ...patch }])]) {
    expect(buildActionItems(await read(partial))[0].kind).toBe("anomaly_drop");
  }
  expect(anomaly?.value).toBe(0);
});

test("complete Search acquisition separates list, product page and daily firsts", async () => {
  const items = await snapshotFor(searchRows());
  expect(items[0].detail).toContain("Search 28 → 14");
  expect(items[0].detail).toContain("Results list 21 → 7");
  expect(items[0].detail).toContain("Product page 7 → 7");
  expect(items[0].recommendation).toMatch(/results list/i);
  expect(items[0].destination).toBe("markets");
  expect(items[0].period).toEqual({ through: "2026-07-04", metric: "downloads" });
  expect(items[1].detail).toContain("Search 2");
  expect(items[1].detail).not.toContain("28 → 14");
});

test("flat Search totals can conceal a move from the results list to a product page", async () => {
  const rows: AnalyticsDay[] = traffic().map((row, i) => ({
    ...row, downloadsProcessed: row.day, discoveryProcessed: row.day,
    searchDownloadPages: i < 7 ? { list: 2, product: 0, other: 0 } : { list: 0, product: 2, other: 0 },
    searchDiscoveryByCountry: {
      DE: { impressions: 50, pageViews: 1, productViews: 1 },
      US: { impressions: i < 7 ? 45 : 140, pageViews: 3, productViews: i < 7 ? 2 : 1 },
    },
  }));
  const [item] = await snapshotFor(rows);
  expect(item.detail).toContain("Search first downloads · Results list 14 → 0 · Product page 0 → 14.");
  expect(item.detail).toContain("Search product page views 21 → 14.");
  expect(item.detail).not.toMatch(/conversion|caused|people/i);
  expect(item.destination).toBe("referrals");
  delete rows[0].downloadsProcessed;
  const [legacy] = await snapshotFor(rows);
  expect(legacy.detail).not.toContain("Results list");
  expect(legacy.detail).toContain("Search product page views 21 → 14.");
  rows[0].downloadsProcessed = rows[0].day;
  delete rows[0].searchDownloadPages;
  const [incomplete] = await snapshotFor(rows);
  expect(incomplete.detail).not.toContain("Results list");
  expect(incomplete.detail).toContain("Search product page views 21 → 14.");
});

test("show Search product views only for a complete reconciled delivery, independently of firsts by country", async () => {
  const rows: AnalyticsDay[] = searchRows().map(r => ({
    ...r, discoveryProcessed: r.day,
    searchDiscoveryByCountry: { DE: { ...r.trafficBySource!["App Store search"], productViews: 2 } },
  }));
  const [item] = await snapshotFor(rows);
  expect(item.detail).toContain("Search product page views 14 → 14.");
  expect(item.detail).toContain("Product page 7 → 7");
  const withoutViews = async () => {
    const [item] = await snapshotFor(rows);
    expect(item.detail).not.toContain("Search product page views");
    expect(item.detail).toContain("Results list 21 → 7");
  };
  delete rows[0].discoveryProcessed;
  await withoutViews();
  rows[0].discoveryProcessed = rows[0].day;
  rows[0].searchDiscoveryByCountry!.DE.pageViews--;
  await withoutViews();
  delete rows[0].searchDiscoveryByCountry;
  await withoutViews();
});

test("an unchanged partition needs no extra line, a shift to other pages does", async () => {
  const rows: AnalyticsDay[] = traffic().map(row => ({
    ...row, downloadsProcessed: row.day, searchDownloadPages: { list: 1, product: 1, other: 0 },
  }));
  expect((await snapshotFor(rows))[0].detail).not.toContain("Results list");
  rows[13].searchDownloadPages = { list: 1, product: 0, other: 1 };
  expect((await snapshotFor(rows))[0].detail).toContain("Results list 7 → 7 · Product page 7 → 6 · Other 0 → 1.");
  rows[1].downloadsProcessed = addDays(snapshot, 1);
  expect((await snapshotFor(rows))[0].detail).not.toContain("Results list");
});

test("does not break a tie in first downloads or views by the channel order", async () => {
  for (const [source, label] of [["Web referrer", "Web referrals"], ["App Store browse", "Browse"]]) {
    const rows = searchRows().map((row, i) => {
      const each = i < 7 ? 4 : 2;
      return {
        ...row, downloads: each * 2, bySource: { "App Store search": each, [source]: each },
        pageViews: i < 7 ? 20 : 16, impressions: 120,
        trafficBySource: {
          "App Store search": { impressions: 115, pageViews: i < 7 ? 12 : 10 },
          [source]: { impressions: 5, pageViews: i < 7 ? 8 : 6 },
        },
      };
    });
    const [item] = await snapshotFor(rows);
    expect(item.detail).toContain("Search page views 84 → 70");
    expect(item.detail).toContain(label + " page views 56 → 42");
    expect(item.recommendation).toContain("Search and " + label);
    expect(item.recommendation).toContain("14 fewer first downloads each");
    expect(item.recommendation).not.toMatch(/screenshot|keyword/i);
    expect(item.destination).toBe("app");
    expect(item.period).toBeUndefined();
  }
});

test("Search firsts per thousand use reconciled Search events and include direct downloads", async () => {
  const rows: AnalyticsDay[] = searchRows().map(r => ({ ...r, discoveryReported: true }));
  const [item] = await snapshotFor(rows);
  expect(item.detail).toContain("Search first downloads per 1,000 Search impressions 42.1 → 10.5");
  expect(item.detail).toContain("across all pages");
  expect(item.detail).not.toMatch(/conversion|caused|people/i);
  delete rows[0].searchDownloadPages;
  expect((await snapshotFor(rows))[0].detail).toContain("Search page breakdown unavailable");
  delete rows[0].downloadsProcessed;
  expect((await snapshotFor(rows))[0].detail).not.toContain("per 1,000 Search impressions");
  rows[0].downloadsProcessed = rows[0].day;
  delete rows[0].discoveryReported;
  expect((await snapshotFor(rows))[0].detail).not.toContain("per 1,000 Search impressions");
  rows[0].discoveryProcessed = rows[0].day;
  expect((await snapshotFor(rows))[0].detail).toContain("42.1 → 10.5");
  rows[0].bySource = {};
  expect((await snapshotFor(rows))[0].detail).not.toContain("per 1,000 Search impressions");
});

test("a zero denominator never creates a Search ratio", async () => {
  const rows: AnalyticsDay[] = searchRows().map((r, i) => ({
    ...r, discoveryReported: true, trafficBySource: {
      "App Store search": { impressions: i < 7 ? 0 : r.impressions, pageViews: r.pageViews },
      "App Store browse": { impressions: i < 7 ? r.impressions : 0, pageViews: 0 },
    },
  }));
  expect((await snapshotFor(rows))[0].detail).not.toContain("per 1,000 Search impressions");
});

test("incomplete or stale day and page data never imply a zero or a list outcome", async () => {
  const rows: AnalyticsDay[] = searchRows();
  delete rows[0].searchDownloadPages;
  expect((await snapshotFor(rows))[0].detail).not.toContain("Results list");
  rows[0] = { ...rows[0], downloads: 0, downloadsProcessed: undefined, bySource: {} };
  const partial = await readSnapshot(rows);
  expect(partial.apps["12"].funnel.message).toContain("6 of 7");
  expect(partial.apps["12"].funnel.message).toContain("incomplete");
  expect(buildActionItems(partial).map(i => i.kind)).toEqual(["anomaly_spike"]);
  rows[13].downloads = 3;
  const [funnel, spike] = await snapshotFor(rows, searchRows());
  expect(funnel.detail).not.toContain("Search impressions");
  expect(spike.detail).not.toContain("Search 2");
});

test("eligibility of Search visibility alerts needs both weeks of dated evidence", async () => {
  const rows = searchRows().map((row, i) => {
    const n = i < 7 ? 4 : 2;
    return { ...row, impressions: n * 25, pageViews: n * 5,
      trafficBySource: { "App Store search": { impressions: n * 25, pageViews: n * 5 } } };
  });
  const result = await snapshotFor(rows);
  expect(result[0].kind).toBe("search_visibility");
  expect(result[0].period).toEqual({ through: "2026-07-04", metric: "impressions" });
  expect(result[0].detail).toContain("Search impressions 700 → 350");
  expect(result[0].recommendation).toMatch(/storefront/i);
  const partial: AnalyticsDay[] = [...rows];
  partial[2] = { ...rows[2], bySource: {} };
  expect((await snapshotFor(partial)).some(r => r.kind === "search_visibility")).toBe(false);
  partial[2] = { ...rows[2], trafficBySource: undefined };
  expect((await snapshotFor(partial)).some(r => r.kind === "search_visibility")).toBe(false);
});

test("channel shifts describe gains as well as losses", async () => {
  const rows = traffic();
  for (const r of rows.slice(7)) {
    r.bySource["Web referrer"] = 1;
    r.downloads += 1;
  }
  const [item] = await snapshotFor(rows);
  expect(item.detail).toContain("App referrals 56 → 21");
  expect(item.detail).toContain("Web referrals 0 → 7");
  expect(item.destination).toBe("referrals");
});

test("a later delivery cannot enrich a saved alert or classify its loss", async () => {
  const prior = searchRows();
  for (const bad of ["2026-07-08", "2026-07-02", "oops"]) {
    const rows = searchRows();
    rows[13].downloadsProcessed = bad;
    const [card, daily] = await snapshotFor(rows, prior);
    expect(card.detail).not.toContain("Results list");
    expect(daily.detail).not.toContain("Search 2");
    expect(card.destination).toBeUndefined();
  }
  const amended: AnalyticsDay[] = [...prior];
  amended[13] = { ...prior[13], discoveryProcessed: "2026-07-08" };
  expect((await snapshotFor(amended, prior))[0].detail).not.toContain("Search impressions");
});

test("no observed Downloads rows cannot create a zero by source", async () => {
  const rows: AnalyticsDay[] = searchRows();
  for (const r of rows.slice(7)) {
    r.downloads = 0;
    r.bySource = {};
    delete r.searchDownloadPages;
    delete r.downloadsProcessed;
  }
  const result = await readSnapshot(rows);
  const item = result.apps["12"].funnel;
  expect(item.message).toContain("0 of 7");
  expect(item.message).not.toContain("Search 28 → 0");
  expect(item.message).toMatch(/incomplete/);
  expect(buildActionItems(result).some(i => i.kind.startsWith("funnel"))).toBe(false);
});

test("a revised source split suppresses a contradicted visibility alert", async () => {
  const rows: AnalyticsDay[] = searchRows().map((row, i) => {
    const n = i < 7 ? 4 : 2;
    return { ...row, impressions: n * 25, pageViews: n * 5,
      trafficBySource: { "App Store search": { impressions: n * 25, pageViews: n * 5 } } };
  });
  const corrected = rows.map(r => ({ ...r, bySource: { "Web referrer": r.downloads } }));
  const result = await readSnapshot(corrected, rows, {
    through: "2026-07-04", downloadsComplete: true,
    rows: [{ country: "US", impressions: [700, 350], views: [140, 70], downloads: [28, 14] }],
  });
  expect(buildActionItems(result).some(t => t.kind === "search_visibility")).toBe(false);
  expect(result.apps["12"].searchMarkets).toBeUndefined();
  expect(weekdayImpact(result)).toMatchObject({
    prior: 28, current: 14, pairs: 7, search: { prior: 0, current: 0 },
  });
  rows[12].discoveryProcessed = "2026-07-08";
  expect((await snapshotFor(rows)).some(t => t.kind === "search_visibility")).toBe(false);
});

test("same-day source corrections update the alert and matched weekday evidence together", async () => {
  const prior = searchRows();
  const revised: AnalyticsDay[] = [...prior];
  revised[13] = { ...revised[13], bySource: { "App Store browse": 2 }, searchDownloadPages: undefined };
  const result = await readSnapshot(revised, prior);
  expect(buildActionItems(result)[0].detail).toContain("Search 28 → 12");
  const totals = weekdayImpact(result);
  expect(totals).toMatchObject({
    prior: 28, current: 14, search: { prior: 28, current: 12 }, browse: { prior: 0, current: 2 },
  });
  expect(totals?.days[6].search).toEqual({ prior: 4, current: 0 });
  expect(totals?.days[6].browse).toEqual({ prior: 0, current: 2 });
  expect(totals?.days[5].search).toEqual({ prior: 4, current: 2 });
});

test("a later delivery cannot replace the saved weekday breakdown", async () => {
  const prior = searchRows();
  const revised: AnalyticsDay[] = [...prior];
  revised[13] = { ...revised[13], downloadsProcessed: addDays(snapshot, 1),
    bySource: { "App Store browse": 2 }, searchDownloadPages: undefined };
  const result = await readSnapshot(revised, prior);
  expect(buildActionItems(result)[0].detail).not.toContain("Search 28 → 12");
  expect(weekdayImpact(result)?.search).toEqual({ prior: 28, current: 14 });
});

test("a matching refresh replaces Search markets with the same delivery, even if a split disappears", async () => {
  const saved: SearchMarkets = {
    through: "2026-07-04", downloadsComplete: true,
    rows: [{ country: "US", impressions: [665, 1330], views: [7, 7], downloads: [28, 14] }],
  };
  const rows: AnalyticsDay[] = searchRows().map(r => ({
    ...r, discoveryProcessed: r.day, discoveryReported: true,
    searchDiscoveryByCountry: { DE: { ...r.trafficBySource!["App Store search"], productViews: 2 } },
    searchDownloadsByCountry: { DE: r.downloads },
  }));
  const read = async () => (await readSnapshot(rows, searchRows(), saved)).apps["12"].searchMarkets;
  expect((await read())?.rows).toEqual([
    { country: "DE", impressions: [665, 1330], views: [14, 14], downloads: [28, 14] },
  ]);
  rows[0].searchDownloadsByCountry = null;
  expect(await read()).toMatchObject({ downloadsComplete: false, rows: [{ country: "DE" }] });
  rows[1].searchDiscoveryByCountry = null;
  expect(await read()).toBeUndefined();
  rows[2].discoveryProcessed = addDays(snapshot, 1);
  expect(await read()).toEqual(saved);
});

test("suppressing an alert for missing Discovery preserves verified first downloads", async () => {
  const saved = searchRows().map(r => ({
    ...r, impressions: r.downloads * 25, pageViews: r.downloads * 5,
    trafficBySource: { "App Store search": { impressions: r.downloads * 25, pageViews: r.downloads * 5 } },
  }));
  const withoutTraffic = saved.map((r, i) => i === 4 ? {
    ...r, impressions: 0, pageViews: 0, discoveryReported: undefined, trafficBySource: undefined,
  } : r);
  const original = await readSnapshot(saved);
  expect(original.apps["12"].funnel.leak).toBe("search_visibility");
  const latest = await readSnapshot(withoutTraffic, saved);
  expect(latest.apps["12"].funnel.comparison).toBeUndefined();
  expect(weekdayImpact(latest)).toEqual(weekdayImpact(original));
  expect(weekdayImpact(latest)).toMatchObject({ pairs: 7, prior: 28, current: 14 });
});

function concentratedWeek() {
  const count = [9, 4, 4, 4, 4, 4, 3, 1, 4, 4, 4, 4, 3, 3];
  return traffic().map((row, i) => {
    const downloads = count[i];
    const product = [4, 2, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 0][i];
    const referrals = [0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0][i];
    const search = downloads - referrals;
    return {
      ...row, downloadsProcessed: row.day, downloads,
      bySource: { "App Store search": search, "App referrer": referrals },
      searchDownloadPages: { list: search - product, product, other: 0 },
    };
  });
}

test("isolates a single influential pair before recommending a listing change", async () => {
  const rows = concentratedWeek();
  const [item] = await snapshotFor(rows);
  expect(item.detail).toContain("First downloads went from 32 to 23");
  expect(item.detail).toContain("Results list 24 → 15");
  expect(item.detail).toContain("Product page 6 → 5");
  expect(item.detail).toContain("2026-06-21 and 2026-06-28");
  expect(item.detail).toContain("9 → 1");
  expect(item.detail).toContain("other six weekdays 23 → 22");
  expect(item.recommendation).toMatch(/dates/);
  expect(item.recommendation).not.toMatch(/screenshot|creative/i);
  expect(item.period).toEqual({ through: "2026-07-04", metric: "downloads" });
});

test("keeps an actionable list change when six other weekdays still lost two first downloads", async () => {
  const rows = concentratedWeek();
  rows[6].downloads += 1;
  rows[6].bySource["App Store search"] += 1;
  rows[6].searchDownloadPages.list += 1;
  const [item] = await snapshotFor(rows);
  expect(item.detail).not.toContain("other six weekdays");
  expect(item.recommendation).toMatch(/results list/i);
});

test("does not describe timing from a partial delivery or a refreshed total", async () => {
  const saved = concentratedWeek();
  const rows: AnalyticsDay[] = concentratedWeek();
  delete rows[0].downloadsProcessed;
  expect((await snapshotFor(rows, saved))[0].detail).not.toContain("other six weekdays");
  rows[0] = { ...saved[0], downloads: 10 };
  expect((await snapshotFor(rows, saved))[0].detail).not.toContain("other six weekdays");
});

function oneDayShift(withinSearch: boolean): AnalyticsDay[] {
  return searchRows().map((row, i) => {
    const list = i === 3 ? 14 : i === 10 ? 0 : 1;
    const lost = i < 7 && i !== 3 ? 2 : 0;
    const gained = i === 10 ? 14 : 0;
    const product = withinSearch ? lost + gained : 0;
    return {
      ...row, impressions: 100, discoveryProcessed: row.day, downloads: list + lost + gained,
      bySource: { "App Store search": list + product, "App Store browse": withinSearch ? 0 : lost,
        "App referrer": withinSearch ? 0 : gained },
      trafficBySource: { "App Store search": { impressions: 100, pageViews: row.pageViews } },
      searchDownloadPages: { list, product, other: 0 },
    };
  });
}

test("isolates a Search loss even when the other six weekdays lost Browse downloads", async () => {
  const [item] = await snapshotFor(oneDayShift(false));
  expect(item.detail).toContain("First downloads went from 32 to 20");
  expect(item.detail).toContain("Search 20 → 6");
  expect(item.detail).toContain("Browse 12 → 0");
  expect(item.detail).toContain("Search first downloads on 2026-06-24 and 2026-07-01 · 14 → 0 · other six weekdays 6 → 6");
  expect(item.recommendation).toMatch(/dates/);
  expect(item.recommendation).not.toMatch(/screenshot|keyword|would not trigger/i);
  expect(item.period).toEqual({ through: "2026-07-04", metric: "downloads" });
});

test("keeps the referral destination and requires the complete source split", async () => {
  const rows = oneDayShift(false);
  for (const row of rows) {
    const source = row.bySource;
    [source["App Store search"], source["App referrer"]] = [source["App referrer"], source["App Store search"]];
    delete row.searchDownloadPages;
  }
  const [item] = await snapshotFor(rows);
  expect(item.detail).toContain("First downloads from app referrals on 2026-06-24 and 2026-07-01");
  expect(item.destination).toBe("referrals");
  rows[0].bySource["App referrer"]++;
  expect((await snapshotFor(rows))[0].detail).not.toContain("other six weekdays");
});

test("isolates a results list loss even when the rest of Search declined across the week", async () => {
  const rows = oneDayShift(true);
  const [item] = await snapshotFor(rows);
  expect(item.detail).toContain("Search 32 → 20");
  expect(item.detail).toContain("Results list 20 → 6 · Product page 12 → 14");
  expect(item.detail).toContain("Search results list first downloads on 2026-06-24 and 2026-07-01 · 14 → 0 · other six weekdays 6 → 6");
  expect(item.recommendation).toMatch(/dates/);
  expect(item.recommendation).not.toMatch(/screenshot|keyword|would not trigger/i);
  delete rows[0].searchDownloadPages;
  expect((await snapshotFor(rows))[0].detail).not.toContain("other six weekdays");
});

test("reports a reversal for the leading Search page without picking a page on a tie", async () => {
  const rows = oneDayShift(true);
  for (const row of rows) {
    const page = row.searchDownloadPages!;
    [page.list, page.product] = [page.product, page.list];
  }
  rows[13].searchDownloadPages!.product++;
  rows[13].bySource["App Store search"]++;
  rows[13].downloads++;
  const [item] = await snapshotFor(rows);
  expect(item.detail).toContain("Search product page first downloads on 2026-06-24 and 2026-07-01 · 14 → 0 · other six weekdays 6 → 7");
  expect(item.recommendation).not.toMatch(/screenshot|keyword/i);
  rows[3].downloads = rows[3].bySource["App Store search"] = rows[3].searchDownloadPages!.product = 13;
  rows[10].downloads = rows[10].bySource["App Store search"] = rows[10].searchDownloadPages!.list = 0;
  const [tie] = await snapshotFor(rows);
  expect(tie.detail).toContain("Results list 12 → 0 · Product page 19 → 7");
  expect(tie.detail).not.toContain("other six weekdays");
});

test("isolates a Search visibility decline that disappears outside one date pair", async () => {
  const rows: AnalyticsDay[] = searchRows().map((row, i) => {
    const impressions = i === 6 ? 500 : 100, pageViews = row.downloads * 5;
    return { ...row, impressions, pageViews, discoveryProcessed: row.day,
      trafficBySource: { "App Store search": { impressions, pageViews } } };
  });
  const [item] = await snapshotFor(rows);
  expect(item.kind).toBe("search_visibility");
  expect(item.detail).toContain("Search impressions 1100 → 700");
  expect(item.detail).toContain("Search impressions on 2026-06-27 and 2026-07-04 · 500 → 100 · other six weekdays 600 → 600");
  expect(item.recommendation).toMatch(/dates/);
  expect(item.recommendation).not.toMatch(/screenshot|keyword|would not trigger/i);
  expect(item.period).toEqual({ through: "2026-07-04", metric: "impressions" });
  delete rows[0].discoveryProcessed;
  expect((await snapshotFor(rows))[0].detail).not.toContain("other six weekdays");
});

function decliningSearch() {
  // App referrals rise while Search falls. The totals and traffic stay flat.
  return traffic().map((row, i) => {
    const search = i < 7 ? 8 : 5;
    return {
      ...row, downloadsProcessed: row.day, downloads: 10, impressions: 100,
      bySource: { "App Store search": search, "App referrer": 10 - search },
      trafficBySource: { "App Store search": { impressions: 100, pageViews: row.pageViews } },
      searchDownloadPages: { list: search - 2, product: 2, other: 0 },
    };
  });
}

test("sends a sustained Search loss to first downloads even when referrals offset it", async () => {
  const [item, spike] = await snapshotFor(decliningSearch());
  expect(item.kind).toBe("search_downloads");
  expect(item.title).toBe("Fewer first downloads from Search");
  expect(item.period).toEqual({ through: "2026-07-04", metric: "downloads" });
  expect(item.detail).toContain("56 → 35");
  expect(item.detail).toContain("App referrals 14 → 35");
  expect(item.recommendation).toContain("storefront");
  expect(item.recommendation).not.toMatch(/screenshot|creative|caus/i);
  expect(item.score).toBe(571);
  expect(spike.kind).toBe("anomaly_spike");
});

test("a revised Search split with unchanged app totals invalidates the saved watch", async () => {
  const saved = decliningSearch();
  const rows = decliningSearch();
  rows[8].bySource = { "App Store search": 4, "App referrer": 6 };
  rows[8].searchDownloadPages.list--;
  const latest = await readSnapshot(rows, saved);
  expect(buildActionItems(latest).map(item => item.kind)).toEqual(["anomaly_spike"]);
  expect(weekdayImpact(latest)).toMatchObject({ pairs: 7, prior: 70, current: 70 });
});
