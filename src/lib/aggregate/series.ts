// src/lib/aggregate/series.ts
import type { ChartCard, Metric, SeriesData, Point } from "@/lib/dashboards/types";
import { isBreakdownCompatible } from "@/lib/dashboards/compatibility";
import { addDays, reviewDay } from "@/lib/dates";
import { isCalendarDay } from "@/lib/countFrom";
import { hasFunnelCoverage, reportedDiscovery, reportedDownloads } from "@/lib/intelligence/funnel";
import type {
  SalesDay, AnalyticsDay, RatingPoint, Review, KeywordRank, AppMeta, RedownloadHistory,
} from "@/lib/store/paths";

export interface RawBundle {
  apps: Record<string, Pick<AppMeta, "name">>;
  sales:     Record<string, SalesDay[]>;
  recovered?: RedownloadHistory;
  analytics: Record<string, AnalyticsDay[]>;
  ratings:   Record<string, Pick<RatingPoint, "day" | "count" | "avg">[]>;
  reviews:   Record<string, Pick<Review, "id" | "createdDate" | "responded">[]>;
  keywords:  Record<string, KeywordRank[]>;
  today: string; // YYYY-MM-DD in Europe/Berlin
}

function rangeWindow(range: ChartCard["range"], today: string): { from: string; to: string } {
  if (range === "all") return { from: "0000-01-01", to: today };
  const to = today;
  if (range === "mtd") return { from: today.slice(0, 8) + "01", to };
  if (range === "ytd") return { from: today.slice(0, 4) + "-01-01", to };
  const days = range === "7d" ? 6 : range === "30d" ? 29 : 89;
  return { from: addDays(today, -days), to };
}

export function chartPeriod(range: ChartCard["range"], today: string, previous = false) {
  const { from, to } = rangeWindow(range, today);
  if (!previous || range === "all") return { from, to, shift: 0 };
  const shift = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  return { from: addDays(from, -shift), to: addDays(from, -1), shift };
}

function inWindow(day: string, w: { from: string; to: string }): boolean {
  return day >= w.from && day <= w.to;
}

type BucketKey = (day: string) => string | undefined;

// Provider days are calendar labels. Align prior days to the current window before
// grouping so partial weeks and months compare the same number of days.
function bucketKey(card: ChartCard, today: string, previous = false): BucketKey {
  const { from, to, shift } = chartPeriod(card.range, today, previous);
  const first = shift ? addDays(from, shift) : from;
  return (day) => {
    if (day < from || day > to) return;
    const aligned = shift ? addDays(day, shift) : day;
    if (card.viz === "heatmap") return aligned;
    let start = aligned;
    if (card.bucket === "month") start = aligned.slice(0, 8) + "01";
    if (card.bucket === "week") {
      const weekday = new Date(aligned + "T00:00:00Z").getUTCDay();
      start = addDays(aligned, -((weekday + 6) % 7));
    }
    return start < first ? first : start;
  };
}

function latestByBucket<T extends { day: string }>(rows: T[], key: BucketKey) {
  const latest = new Map<string, T>();
  for (const row of rows) {
    const start = key(row.day);
    if (!start) continue;
    const prev = latest.get(start);
    if (!prev || prev.day <= row.day) latest.set(start, row);
  }
  return latest;
}

function sortedPoints(values: Map<string, number>): Point[] {
  return [...values].sort(([a], [b]) => a.localeCompare(b)).map(([day, value]) => ({ day, value }));
}

type ComparisonRow = { day: string; value: number | null; compare?: number | null };

export function comparisonRows(data: Extract<SeriesData, { kind: "area" | "bar" }>): ComparisonRow[] {
  const unranked = data.kind === "area" ? data.unranked ?? [] : [];
  if (!data.compare?.length && !unranked.length) return data.points;
  const values = new Map(data.points.map(p => [p.day, p.value]));
  const compare = new Map(data.compare?.map(p => [p.day, p.value]));
  return [...new Set([...values.keys(), ...compare.keys(), ...unranked])].sort().map(day => ({
    day, value: values.get(day) ?? null, compare: compare.get(day) ?? null,
  }));
}

function appIdsFor(card: ChartCard, raw: RawBundle): string[] {
  return card.appIds === "all" ? Object.keys(raw.apps) : card.appIds;
}

function metricValueFromRow(
  metric: Metric, src: "sales" | "analytics" | "ratings",
  row: SalesDay | AnalyticsDay | Pick<RatingPoint, "day" | "count" | "avg">,
): number {
  if (src === "sales") {
    const r = row as SalesDay;
    if (metric === "downloads") return r.total;
    if (metric === "proceedsUsd") return r.proceedsEur ?? r.proceedsUsd;
  }
  if (src === "analytics") {
    const r = row as AnalyticsDay;
    if (metric === "downloads") return r.downloads;
    if (metric === "impressions") return r.impressions;
    if (metric === "pageViews") return r.pageViews;
    if (metric === "sessions") return r.sessions;
    if (metric === "activeDevices") return r.activeDevices;
    if (metric === "deletions") return r.deletions;
    if (metric === "crashes") return r.crashes;
  }
  if (src === "ratings") {
    if (metric === "ratingsCount" && "count" in row) return row.count;
  }
  return 0;
}

function sourceFor(metric: Metric): "sales" | "analytics" | "ratings" | "reviews" | "keywords" | "derived" {
  // `downloads` lives in BOTH sources: analytics ("App Units", matches ASC Overview) and
  // the finance sales TSV. For free apps the sales TSV is empty and lags ~24h, so downloads
  // is resolved with an analytics-first fallback in appDayMap, not here.
  if (metric === "downloads") return "analytics";
  if (["redownloads", "proceedsUsd"].includes(metric)) return "sales";
  if (["impressions", "pageViews", "sessions", "activeDevices", "deletions", "crashes"].includes(metric)) return "analytics";
  if (metric === "ratingsCount") return "ratings";
  if (metric === "reviewCount") return "reviews";
  if (metric === "keywordRank") return "keywords";
  return "derived";
}

function bucketRatios(metric: Metric, apps: string[], raw: RawBundle, key: BucketKey): Map<string, number> {
  const totals = new Map<string, { numerator: number; denominator: number }>();
  function add(date: string, numerator: number, denominator: number) {
    const day = key(date);
    if (!day) return;
    const t = totals.get(day) ?? { numerator: 0, denominator: 0 };
    t.numerator += numerator;
    t.denominator += denominator;
    totals.set(day, t);
  }
  const installs = metric === "convPageToInstall";
  for (const appId of apps) {
    if (metric === "avgRating") {
      for (const r of latestByBucket((raw.ratings[appId] ?? []).filter(r => r.count > 0), key).values()) add(r.day, r.avg * r.count, r.count);
      continue;
    }
    if (metric === "responseRate") {
      for (const r of raw.reviews[appId] ?? []) add(reviewDay(r.createdDate), Number(r.responded), 1);
      continue;
    }
    for (const r of raw.analytics[appId] ?? []) {
      if (installs ? !hasFunnelCoverage(r, raw.today) : !reportedDiscovery(r, raw.today)) continue;
      add(r.day, installs ? r.downloads : r.pageViews, installs ? r.pageViews : r.impressions);
    }
  }
  const ratios = new Map<string, number>();
  for (const [day, t] of totals) if (t.denominator > 0) ratios.set(day, t.numerator / t.denominator);
  return ratios;
}

function redownloadDays(raw: RawBundle, appId: string): Pick<SalesDay, "day" | "total" | "byCountry">[] {
  const history = raw.recovered?.[appId] ?? {};
  const current = (raw.sales[appId] ?? [])
    .filter(r => !history[r.day] && (r.redownloads || r.redownloadsByCountry || r.reportAvailable))
    .map(r => ({ day: r.day, total: r.redownloads, byCountry: r.redownloadsByCountry ?? {} }));
  const recovered = Object.entries(history).map(([day, byCountry]) => ({
    day, byCountry, total: Object.values(byCountry).reduce((a, b) => a + b, 0),
  }));
  return [...current, ...recovered];
}

function appDayMap(card: ChartCard, appId: string, raw: RawBundle): Map<string, number> {
  const src = sourceFor(card.metric);
  const out = new Map<string, number>();
  // Downloads: analytics is the source of truth (matches ASC Overview); fall back to the
  // finance sales TSV only when analytics has no download reports for this app.
  if (card.metric === "downloads") {
    const analytics = (raw.analytics[appId] ?? []).filter(r => reportedDownloads(r, raw.today));
    if (analytics.length) {
      for (const r of analytics) out.set(r.day, r.downloads);
    } else {
      for (const r of raw.sales[appId] ?? []) {
        if (isCalendarDay(r.day) && r.day <= raw.today && (r.total || r.reportAvailable)) out.set(r.day, r.total);
      }
    }
    return out;
  }
  if (card.metric === "redownloads") {
    for (const r of redownloadDays(raw, appId)) out.set(r.day, r.total);
  } else if (src === "sales") {
    for (const r of raw.sales[appId] ?? []) {
      const value = metricValueFromRow(card.metric, "sales", r);
      if (value || r.reportAvailable) out.set(r.day, value);
    }
  } else if (src === "analytics") {
    for (const r of raw.analytics[appId] ?? []) {
      // The parser initializes every metric to zero, including uncollected usage
      // metrics. Only Discovery events establish coverage for its two counters.
      const value = metricValueFromRow(card.metric, "analytics", r);
      const discovery = card.metric === "impressions" || card.metric === "pageViews";
      if (discovery ? reportedDiscovery(r, raw.today) : value) out.set(r.day, value);
    }
  } else if (src === "ratings") {
    // A lookup with no successful storefront results also returns count zero.
    for (const r of raw.ratings[appId] ?? []) {
      if (r.count > 0) out.set(r.day, metricValueFromRow(card.metric, "ratings", r));
    }
  } else if (src === "reviews") {
    for (const rv of raw.reviews[appId] ?? []) {
      const day = reviewDay(rv.createdDate);
      out.set(day, (out.get(day) ?? 0) + 1);
    }
  }
  return out;
}

function aggregatePoints(card: ChartCard, raw: RawBundle, apps: string[], key: BucketKey): Point[] {
  if (sourceFor(card.metric) === "derived") return sortedPoints(bucketRatios(card.metric, apps, raw, key));
  const merged = new Map<string, number>();
  const add = (day: string, value: number) => merged.set(day, (merged.get(day) ?? 0) + value);
  for (const appId of apps) {
    const daily = appDayMap(card, appId, raw);
    // Each app can have a different last observation within a period.
    if (card.metric === "ratingsCount" || card.metric === "activeDevices") {
      const rows = Array.from(daily, ([day, value]) => ({ day, value }));
      for (const [start, row] of latestByBucket(rows, key)) add(start, row.value);
    } else {
      for (const [day, value] of daily) {
        const start = key(day);
        if (start) add(start, value);
      }
    }
  }
  return sortedPoints(merged);
}

function breakdownByApp(card: ChartCard, raw: RawBundle): { key: string; label: string; points: Point[] }[] {
  const key = bucketKey(card, raw.today);
  return appIdsFor(card, raw).map(appId => ({
    key: appId, label: raw.apps[appId]?.name ?? appId, points: aggregatePoints(card, raw, [appId], key),
  })).filter((s) => s.points.length > 0);
}

function breakdownByCountry(card: ChartCard, raw: RawBundle): { key: string; label: string; points: Point[] }[] {
  const apps = appIdsFor(card, raw);
  const key = bucketKey(card, raw.today);
  const perCountry = new Map<string, Map<string, number>>();
  for (const appId of apps) {
    const rows = card.metric === "redownloads" ? redownloadDays(raw, appId) : raw.sales[appId] ?? [];
    for (const r of rows) {
      const day = key(r.day);
      if (!day) continue;
      for (const [country, v] of Object.entries(r.byCountry)) {
        if (!perCountry.has(country)) perCountry.set(country, new Map());
        const m = perCountry.get(country)!;
        m.set(day, (m.get(day) ?? 0) + v);
      }
    }
  }
  return [...perCountry.entries()].map(([country, m]) => ({
    key: country, label: country,
    points: sortedPoints(m),
  }));
}

function breakdownBySource(card: ChartCard, raw: RawBundle): { key: string; label: string; points: Point[] }[] {
  const apps = appIdsFor(card, raw);
  const key = bucketKey(card, raw.today);
  const perSource = new Map<string, Map<string, number>>();
  for (const appId of apps) {
    const analytics = (raw.analytics[appId] ?? []).filter(r => reportedDownloads(r, raw.today));
    // The total falls back to Sales and Trends until the first analytics download report.
    // These records have no channel, even when the download count is known.
    const rows = analytics.length ? analytics : Array.from(appDayMap(card, appId, raw),
      ([day, downloads]) => ({ day, downloads, bySource: { Unattributed: downloads } }));
    for (const r of rows) {
      const day = key(r.day);
      if (!day) continue;
      // Keep undisclosed sources in the chart without attributing them to a known channel.
      const counts = { ...r.bySource };
      const missing = r.downloads - Object.values(counts).reduce((sum, n) => sum + n, 0);
      if (missing > 0) counts.Unattributed = (counts.Unattributed ?? 0) + missing;
      for (const [source, v] of Object.entries(counts)) {
        if (!perSource.has(source)) perSource.set(source, new Map());
        const m = perSource.get(source)!;
        m.set(day, (m.get(day) ?? 0) + v);
      }
    }
  }
  return [...perSource.entries()].map(([source, m]) => ({
    key: source, label: source,
    points: sortedPoints(m),
  }));
}

function multiSeries(card: ChartCard, raw: RawBundle): { key: string; label: string; points: Point[] }[] {
  if (card.viz === "smallMultiples") return breakdownByApp({ ...card, appIds: "all" }, raw);
  if (!isBreakdownCompatible(card.metric, card.breakdown)) return breakdownByApp(card, raw);
  if (card.breakdown === "country") return breakdownByCountry(card, raw);
  if (card.breakdown === "source")  return breakdownBySource(card, raw);
  return breakdownByApp(card, raw);
}

function funnelSeries(card: ChartCard, raw: RawBundle): Extract<SeriesData, { kind: "funnel" }> {
  const apps = appIdsFor(card, raw);
  const window = rangeWindow(card.range, raw.today);
  const pending = new Set<string>();
  let impressions = 0, pageViews = 0, downloads = 0, matchedRows = 0;
  for (const appId of apps) {
    for (const r of raw.analytics[appId] ?? []) {
      if (!inWindow(r.day, window)) continue;
      if (!hasFunnelCoverage(r, raw.today)) {
        pending.add(r.day);
        continue;
      }
      matchedRows++;
      impressions += r.impressions;
      pageViews   += r.pageViews;
      downloads   += r.downloads;
    }
  }
  const rate = (a: number, b: number) => (b > 0 ? a / b : undefined);
  return {
    kind: "funnel",
    matchedRows,
    pendingDays: pending.size,
    stages: [
      { label: "Impressions", value: impressions },
      { label: "Page views", value: pageViews, rate: rate(pageViews, impressions) },
      { label: "First downloads", value: downloads, rate: rate(downloads, pageViews) },
    ],
  };
}

// A position is meaningful only for one app, search term, and storefront.
function rankSeries(card: ChartCard, raw: RawBundle, keyForDay: BucketKey) {
  const groups = new Map<string, { key: string; label: string; rows: KeywordRank[] }>();
  for (const id of appIdsFor(card, raw)) {
    for (const r of raw.keywords[id] ?? []) {
      if (card.keywordTerm && r.term !== card.keywordTerm) continue;
      const key = JSON.stringify([id, r.country, r.term]);
      if (!groups.has(key)) groups.set(key, {
        key, label: `${raw.apps[id]?.name ?? id} · ${r.term} (${r.country.toUpperCase()})`, rows: [],
      });
      groups.get(key)!.rows.push(r);
    }
  }
  return [...groups.values()].flatMap(({ key, label, rows }) => {
    const observations = latestByBucket(rows, keyForDay);
    if (!observations.size) return [];
    const values = new Map<string, number>();
    const unranked: string[] = [];
    for (const [day, row] of observations) {
      if (row.rank != null) values.set(day, row.rank);
      else unranked.push(day);
    }
    return [{ key, label, points: sortedPoints(values), ...(unranked.length ? { unranked } : {}) }];
  });
}

export function buildSeries(card: ChartCard, raw: RawBundle): SeriesData {
  const key = bucketKey(card, raw.today);
  const watches = card.metric === "keywordRank" ? rankSeries(card, raw, key) : undefined;
  const ranks = watches?.filter(s => s.points.length > 0);
  if (ranks && (ranks.length > 1 || card.viz === "multiLine")) {
    return { kind: "multiLine", series: ranks.length ? ranks : watches ?? [] };
  }
  if (card.viz === "area" || card.viz === "bar" || card.viz === "heatmap") {
    const apps = appIdsFor(card, raw);
    if (card.viz === "area" && watches && watches.length > 1 && !ranks?.length) {
      // Keep the completed checks, without choosing one of several past ranks.
      const unranked = [...new Set(watches.flatMap(w => w.unranked ?? []))];
      return card.compare === "prevPeriod" && card.range !== "all"
        ? { kind: "area", points: [], compare: [], unranked }
        : { kind: "area", points: [], unranked };
    }
    // One watched term can lose its rank but still have a valid prior position.
    const rank = ranks?.[0] ?? (watches?.length === 1 ? watches[0] : undefined);
    const points = ranks ? rank?.points ?? [] : aggregatePoints(card, raw, apps, key);
    if (card.viz !== "heatmap" && card.compare === "prevPeriod" && card.range !== "all") {
      const previous = bucketKey(card, raw.today, true);
      if (ranks) {
        const prior = rankSeries(card, raw, previous).find(s => s.key === rank?.key);
        const compare = prior?.points ?? [];
        // Only dates missing from both plotted lines need their own axis label.
        const gaps = new Set([...(rank?.unranked ?? []), ...(prior?.unranked ?? [])]);
        for (const p of [...points, ...compare]) gaps.delete(p.day);
        return { kind: card.viz, points, compare, ...(gaps.size ? { unranked: [...gaps] } : {}) };
      }
      return { kind: card.viz, points, compare: aggregatePoints(card, raw, apps, previous) };
    }
    return { kind: card.viz, points, ...(rank?.unranked ? { unranked: rank.unranked } : {}) };
  }
  if (card.viz === "multiLine" || card.viz === "stackedArea" || card.viz === "smallMultiples") {
    return { kind: card.viz, series: multiSeries(card, raw) };
  }
  if (card.viz === "funnel") return funnelSeries(card, raw);
  throw new Error(`unknown viz "${card.viz}"`);
}
