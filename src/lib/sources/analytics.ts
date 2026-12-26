import { isCalendarDay } from "@/lib/countFrom";
import type { AnalyticsDay } from "@/lib/store/paths";

// Keep category names only. Apple can add new values, and Source Info may
// contain referrer or campaign details that do not belong in this breakdown.
const SOURCE_TYPES = new Set([
  "App Store search", "App Store browse", "App referrer", "Web referrer",
  "Institutional purchase", "Unavailable",
]);

export function sourceTotals(week: AnalyticsDay[]) {
  const sources = new Map<string, number>();
  for (const row of week) {
    if (row.downloadsPending || !Number.isSafeInteger(row.downloads) || !row.bySource ||
        typeof row.bySource !== "object" || Array.isArray(row.bySource)) return;
    let total = 0;
    for (const [source, count] of Object.entries(row.bySource)) {
      if (!SOURCE_TYPES.has(source) || !Number.isSafeInteger(count) || count < 0) return;
      total += count;
      sources.set(source, (sources.get(source) ?? 0) + count);
    }
    if (!Number.isSafeInteger(total) || total !== row.downloads) return;
  }
  return sources;
}

type TrafficDay = Pick<AnalyticsDay, "impressions" | "pageViews" | "trafficBySource">;

export function reconciledTraffic(row: TrafficDay): AnalyticsDay["trafficBySource"] {
  const split = row.trafficBySource;
  if (!split || (!row.impressions && !row.pageViews) ||
      !Number.isSafeInteger(row.impressions) || !Number.isSafeInteger(row.pageViews)) return;
  let impressions = 0, pageViews = 0;
  for (const [source, counts] of Object.entries(split)) {
    if (!SOURCE_TYPES.has(source) || !counts ||
        !Number.isSafeInteger(counts.impressions) || counts.impressions < 0 ||
        !Number.isSafeInteger(counts.pageViews) || counts.pageViews < 0) return;
    impressions += counts.impressions;
    pageViews += counts.pageViews;
  }
  if (impressions === row.impressions && pageViews === row.pageViews) return split;
}

function reconcileDays(rows: Record<string, AnalyticsDay>) {
  for (const row of Object.values(rows)) {
    if (!reconciledTraffic(row)) delete row.trafficBySource;
  }
  return rows;
}

// ASC's analytics CSVs are long-format (one row per dimension combination, value
// in `Counts`). Two report shapes we care about:
//   - "App Downloads Standard": has `Download Type` + `Source Type` + `Counts`.
//     First-time download counts → AnalyticsDay.downloads.
//   - "App Store Discovery and Engagement Standard": has `Event` + `Source Type` + `Counts`.
//     Event = "Impression" → impressions; "Page view" → pageViews.
// Delimiter is tab in Apple's actual output; comma supported for fixtures.
//
// Apple sends one CSV per segment per instance. We accept an array of chunks so
// the caller can pass however many segments were fetched without having to
// concatenate (concatenation breaks the header-on-line-1 contract).
export function parseAnalyticsCsvs(chunks: string[]): Record<string, AnalyticsDay> {
  const { downloads, traffic } = parseInstance(chunks);
  const rows: Record<string, AnalyticsDay> = {};
  for (const row of Object.values(downloads)) if (row) rows[row.day] = row;
  for (const row of Object.values(traffic)) {
    if (!row) continue;
    mergeDayInto(rows, row);
    if (downloads[row.day] === null) rows[row.day].downloadsPending = true;
  }
  return reconcileDays(rows);
}

export function parseAnalyticsCsv(text: string): Record<string, AnalyticsDay> {
  return parseAnalyticsCsvs([text]);
}

export interface AnalyticsCsvGroup { report: string; processingDate: string; segments: string[] }

const DOWNLOADS = "App Downloads Standard";
const DISCOVERY = "App Store Discovery and Engagement Standard";

// One ONGOING DAILY report produces many instances, each restating a rolling window of recent
// dates — so the SAME calendar date appears in several instances. Summing every instance
// double-counts those dates (the NetGuard 26-vs-13 bug). Per report, take each date from its
// NEWEST instance only; segments WITHIN an instance are non-overlapping partitions and are
// still summed. The two report shapes write disjoint fields (downloads/bySource vs
// impressions/pageViews), so merging per date across reports stays correct.
export function parseAnalyticsGroups(groups: AnalyticsCsvGroup[]): Record<string, AnalyticsDay> {
  const byReport = new Map<string, AnalyticsCsvGroup[]>();
  for (const g of groups) {
    const list = byReport.get(g.report);
    if (list) list.push(g); else byReport.set(g.report, [g]);
  }
  const acc: Record<string, AnalyticsDay> = {};
  const downloadCoverage = new Map<string, boolean>();
  let downloadsThrough = "";
  for (const [report, insts] of byReport) {
    const newestFirst = [...insts].sort((a, b) => b.processingDate.localeCompare(a.processingDate));
    const claimed = new Set<string>();
    for (const inst of newestFirst) {
      const { downloads, traffic } = parseInstance(inst.segments, report);
      for (const [day, row] of Object.entries(report === DOWNLOADS ? downloads : traffic)) {
        if (claimed.has(day)) continue; // a newer instance of this report already supplied this date
        if (report === DOWNLOADS && !downloadCoverage.get(day)) downloadCoverage.set(day, row !== null);
        if (!row) continue;
        // A rolling zero confirms coverage but cannot erase an earlier
        // positive delivery. Keep looking until the newest positive wins.
        if (row.downloads || row.impressions || row.pageViews) claimed.add(day);
        if (report === DOWNLOADS && day > downloadsThrough) downloadsThrough = day;
        mergeDayInto(acc, row);
      }
    }
  }
  // The independent Discovery report may arrive first. Its most recent
  // impressions are real, but can't establish a day with zero downloads.
  for (const row of Object.values(acc)) {
    // A later report date cannot confirm a zero on a known damaged day.
    if (!row.downloads && (row.day > downloadsThrough || downloadCoverage.get(row.day) === false)) {
      row.downloadsPending = true;
    }
  }
  return reconcileDays(acc);
}

function mergeDayInto(acc: Record<string, AnalyticsDay>, d: AnalyticsDay): void {
  const t = (acc[d.day] ??= emptyDay(d.day));
  if (d.discoveryReported) t.discoveryReported = true;
  t.impressions += d.impressions;
  t.pageViews += d.pageViews;
  t.downloads += d.downloads;
  for (const [src, n] of Object.entries(d.bySource)) t.bySource[src] = (t.bySource[src] ?? 0) + n;
  for (const [source, counts] of Object.entries(d.trafficBySource ?? {})) {
    const bucket = trafficBucket(t, source);
    bucket.impressions += counts.impressions;
    bucket.pageViews += counts.pageViews;
  }
}

function trafficBucket(day: AnalyticsDay, source: string) {
  day.trafficBySource ??= {};
  return (day.trafficBySource[source] ??= { impressions: 0, pageViews: 0 });
}

// Null invalidates a date across all segments of just this report delivery.
type ReportDays = Record<string, AnalyticsDay | null>;

function parseInstance(chunks: string[], report?: string): { downloads: ReportDays; traffic: ReportDays } {
  const downloads: ReportDays = {}, traffic: ReportDays = {};
  for (const text of chunks) {
    // Without a date we cannot isolate the damage to one part of the report.
    if (mergeChunkInto(downloads, traffic, text, report) === "undated") return { downloads: {}, traffic: {} };
  }
  return { downloads, traffic };
}

function mergeChunkInto(
  downloads: ReportDays, traffic: ReportDays, text: string, report?: string,
): "undated" | void {
  if (!text || !text.trim()) return;
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return;
  const delim = lines[0].includes("\t") ? "\t" : ",";
  const { cells: header, valid: validHeader } = parseLine(lines[0], delim);
  const idx = (name: string) => header.indexOf(name);
  const iDate = idx("Date");
  const iCounts = idx("Counts");
  const iDownloadType = idx("Download Type");
  const iEvent = idx("Event");
  const iSource = idx("Source Type");
  const kind = report ?? (iDownloadType >= 0 ? DOWNLOADS : iEvent >= 0 ? DISCOVERY : undefined);
  if (kind !== DOWNLOADS && kind !== DISCOVERY) return;
  const days = kind === DOWNLOADS ? downloads : traffic;
  const iType = kind === DOWNLOADS ? iDownloadType : iEvent;
  const validColumns = validHeader && iType >= 0 && iCounts >= 0 && new Set(header).size === header.length &&
    (kind === DOWNLOADS ? iEvent < 0 : iDownloadType < 0);
  for (let i = 1; i < lines.length; i++) {
    const { cells, valid } = parseLine(lines[i], delim);
    const day = cells[iDate];
    if (!isCalendarDay(day)) {
      if (report) return "undated";
      continue;
    }
    if (days[day] === null) continue;
    const type = cells[iType]?.trim();
    if (!validColumns || !valid || cells.length !== header.length || !type) {
      days[day] = null;
      continue;
    }
    if (kind === DISCOVERY && type !== "Impression" && type !== "Page view") continue;
    const n = parseCount(cells[iCounts]);
    if (n === undefined) {
      days[day] = null;
      continue;
    }
    if (kind === DOWNLOADS && type !== "First-time download") {
      if (n > 0) days[day] ??= emptyDay(day);
      continue;
    }
    const metric = kind === DOWNLOADS ? "downloads" : type === "Impression" ? "impressions" : "pageViews";
    const d = (days[day] ??= emptyDay(day));
    if (!Number.isSafeInteger(d[metric] + n)) {
      days[day] = null;
      continue;
    }
    if (kind === DISCOVERY) d.discoveryReported = true;
    if (n === 0) continue;
    d[metric] += n;
    const source = cells[iSource]?.trim();
    if (!SOURCE_TYPES.has(source)) continue;
    if (metric === "downloads") d.bySource[source] = (d.bySource[source] ?? 0) + n;
    else trafficBucket(d, source)[metric] += n;
  }
}

function emptyDay(day: string): AnalyticsDay {
  return { day, impressions: 0, pageViews: 0, downloads: 0, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0, bySource: {} };
}

export function parseCount(value: string) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) return;
  const count = Number(value.replaceAll(",", ""));
  if (Number.isSafeInteger(count)) return count;
}

export function splitLine(line: string, delim: string): string[] {
  return parseLine(line, delim).cells;
}

export function parseLine(line: string, delim: string) {
  const cells: string[] = [];
  let cur = "", quoted = false, valid = true;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; continue; }
      if (!quoted && i > 0 && line[i - 1] !== delim) valid = false;
      if (quoted && i + 1 < line.length && line[i + 1] !== delim) valid = false;
      quoted = !quoted;
    }
    else if (c === delim && !quoted) { cells.push(cur); cur = ""; }
    else cur += c;
  }
  cells.push(cur);
  return { cells, valid: valid && !quoted };
}

export async function ensureOngoingRequest(
  appId: string,
  list: (appId: string) => Promise<{ id: string }[]>,
  create: (appId: string) => Promise<{ id: string }>,
): Promise<string> {
  const existing = await list(appId);
  if (existing.length > 0) return existing[0].id;
  return (await create(appId)).id;
}
