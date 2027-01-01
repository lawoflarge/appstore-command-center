import { isCalendarDay } from "@/lib/countFrom";
import { berlinDay } from "@/lib/dates";
import type { AnalyticsDay, SearchDownloadPages } from "@/lib/store/paths";

// Keep category names only. Apple can add new values, and Source Info may
// contain referrer or campaign details that do not belong in this breakdown.
const SOURCE_TYPES = new Set([
  "App Store search", "App Store browse", "App referrer", "Web referrer",
  "Institutional purchase", "Unavailable",
]);
const SEARCH = "App Store search";
const COUNTRY = /^[A-Z]{2}$/;

export function sourceTotals(week: Pick<AnalyticsDay, "downloads" | "downloadsPending" | "bySource">[]) {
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

// Keep only a complete partition of this day's Search firsts. A missing Page
// Type or a Discovery-only date cannot establish a zero for either category.
export function reconciledSearchPages(row: Pick<AnalyticsDay,
  "downloads" | "downloadsPending" | "bySource" | "searchDownloadPages">): AnalyticsDay["searchDownloadPages"] {
  const pages = row.searchDownloadPages;
  if (!pages || typeof pages !== "object" || Array.isArray(pages)) return;
  const { list, product, other } = pages;
  if (![list, product, other].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  const totals = sourceTotals([row]);
  if (totals && list + product + other === (totals.get("App Store search") ?? 0)) return { list, product, other };
}

type DownloadFields = Pick<AnalyticsDay,
  "downloads" | "bySource" | "downloadsPending" | "downloadsProcessed" | "searchDownloadPages" |
  "searchDownloadsByCountry" | "searchDownloadPagesByCountry">;

// Missing countries mean zero only when every Search event is accounted for.
// In particular, a Discovery-only day also starts with zero downloads.
export function reportedSearchDownloads(row: AnalyticsDay) {
  const sources = sourceTotals([row]);
  if (!sources || (!row.downloads && (!isCalendarDay(row.downloadsProcessed) || row.downloadsProcessed < row.day))) return;
  const { searchDownloadsByCountry: countries = {} } = row;
  if (!countries || typeof countries !== "object" || Array.isArray(countries)) return;
  let total = 0;
  for (const [country, n] of Object.entries(countries)) {
    if (!COUNTRY.test(country) || !Number.isSafeInteger(n) || n < 0) return;
    total += n;
  }
  if (total === (sources.get(SEARCH) ?? 0)) return countries;
}

// Separate country and page totals cannot tell us which page a country used.
// Require a joint count from the same Downloads rows and check both margins.
export function reportedSearchDownloadPagesByCountry(row: AnalyticsDay): Record<string, SearchDownloadPages> | undefined {
  const countries = reportedSearchDownloads(row);
  const pages = reconciledSearchPages(row);
  if (!countries || !pages) return;
  const { searchDownloadPagesByCountry: byCountry = {} } = row;
  if (!byCountry || typeof byCountry !== "object" || Array.isArray(byCountry)) return;
  let list = 0, product = 0, other = 0;
  for (const [country, counts] of Object.entries(byCountry)) {
    if (!COUNTRY.test(country) || !counts || typeof counts !== "object" || Array.isArray(counts) ||
        Object.keys(counts).length !== 3 ||
        ![counts.list, counts.product, counts.other].every(n => Number.isSafeInteger(n) && n >= 0) ||
        counts.list + counts.product + counts.other !== countries[country]) return;
    list += counts.list;
    product += counts.product;
    other += counts.other;
  }
  if (list === pages.list && product === pages.product && other === pages.other) return byCountry;
}

export function reportedSearchMarkets(row: AnalyticsDay) {
  const sources = reportedTraffic(row);
  if (!sources) return;
  const { searchDiscoveryByCountry: countries = {} } = row;
  if (!countries || typeof countries !== "object" || Array.isArray(countries)) return;
  let impressions = 0, pageViews = 0;
  for (const [country, v] of Object.entries(countries)) {
    if (!COUNTRY.test(country) || !v || Object.keys(v).length !== 3 ||
        ![v.impressions, v.pageViews, v.productViews].every(n => Number.isSafeInteger(n) && n >= 0) ||
        v.productViews > v.pageViews) return;
    impressions += v.impressions;
    pageViews += v.pageViews;
  }
  const search = sources[SEARCH];
  if (impressions === (search?.impressions ?? 0) && pageViews === (search?.pageViews ?? 0)) return countries;
}

// Keep zero-only dates and legacy rows sparse. A disputed partition must
// survive serialization so replaying the same processing date cannot heal it.
function downloadCountries(row: AnalyticsDay) {
  return row.searchDownloadsByCountry === undefined ? undefined : reportedSearchDownloads(row) ?? null;
}

function downloadPageCountries(row: AnalyticsDay) {
  return row.searchDownloadPagesByCountry === undefined ? undefined : reportedSearchDownloadPagesByCountry(row) ?? null;
}

function discoveryCountries(row: AnalyticsDay) {
  return row.searchDiscoveryByCountry === undefined ? undefined : reportedSearchMarkets(row) ?? null;
}

function tiedCountries<T>(
  a: Record<string, T> | null | undefined, b: Record<string, T> | null | undefined, equal: (x: T, y: T) => boolean,
) {
  if (a === null || b === null) return null;
  if (!a || !b) return a ?? b;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([k, v]) => k in b && equal(v, b[k])) ? a : null;
}

// Use the same winner within a batch and across refreshes. An update-only
// delivery can age out an earlier positive. A failed fetch can leave only an
// older positive. Neither should replace the last known positive snapshot.
export function mergeDownloads(prev: AnalyticsDay, inc: AnalyticsDay, today = berlinDay()): DownloadFields {
  const date = ({ downloadsProcessed: d, day }: AnalyticsDay) =>
    isCalendarDay(d) && d >= day && d <= today ? d : "";
  const a = date(prev), b = date(inc);
  const tie = Boolean(a) && a === b;
  const pending = (downloadsProcessed: string): DownloadFields => ({
    downloads: 0, bySource: {}, downloadsPending: true, downloadsProcessed, searchDownloadPages: undefined,
    searchDownloadsByCountry: undefined, searchDownloadPagesByCountry: undefined,
  });
  // Only a newer positive can resolve a dated conflict between positives.
  // An update-only row may simply mean the first downloads aged out.
  if (prev.downloadsPending && inc.downloadsPending && (a || b)) return pending(a > b ? a : b);
  if (a && prev.downloadsPending && (!inc.downloads || a >= b)) return pending(a);
  if (b && inc.downloadsPending && (!prev.downloads || b >= a)) return pending(b);
  const sameKind = Boolean(prev.downloads) === Boolean(inc.downloads);
  const choosePrevious = sameKind ? a > b || (!b && !inc.downloads && !inc.searchDownloadPages) : prev.downloads > 0;
  const winner = choosePrevious ? prev : inc;
  const fields: DownloadFields = {
    downloads: winner.downloads, bySource: winner.bySource,
    downloadsPending: inc.downloadsPending && prev.downloadsPending,
    downloadsProcessed: date(winner) || undefined, searchDownloadPages: reconciledSearchPages(winner),
    searchDownloadsByCountry: downloadCountries(winner), searchDownloadPagesByCountry: downloadPageCountries(winner),
  };
  if (!tie || !sameKind) return fields;
  // Tied deliveries have no relative order. Keep only the levels that agree.
  if (prev.downloads !== inc.downloads) return pending(a);
  const left = sourceTotals([prev]), right = sourceTotals([inc]);
  if (!left || !right || [...SOURCE_TYPES].some(k => (left.get(k) ?? 0) !== (right.get(k) ?? 0)))
    return { ...fields, bySource: {}, searchDownloadPages: undefined,
      searchDownloadsByCountry: undefined, searchDownloadPagesByCountry: undefined };
  fields.searchDownloadsByCountry = tiedCountries(downloadCountries(prev), downloadCountries(inc), (x, y) => x === y);
  const equalPages = (x: SearchDownloadPages, y: SearchDownloadPages) =>
    x.list === y.list && x.product === y.product && x.other === y.other;
  const p = reconciledSearchPages(prev), q = reconciledSearchPages(inc);
  if (!p || !q || !equalPages(p, q)) fields.searchDownloadPages = undefined;
  fields.searchDownloadPagesByCountry = fields.searchDownloadPages && fields.searchDownloadsByCountry
    ? tiedCountries(downloadPageCountries(prev), downloadPageCountries(inc), equalPages) : undefined;
  return fields;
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

// A confirmed empty Discovery report contributes zero to every source.
// Keep the stored source split absent so a conflicting revision stays detectable.
export function reportedTraffic(row: TrafficDay & { discoveryReported?: boolean }): AnalyticsDay["trafficBySource"] {
  const split = row.trafficBySource;
  if (row.discoveryReported === true && row.impressions === 0 && row.pageViews === 0 &&
      (split === undefined || (split && typeof split === "object" && !Array.isArray(split) && !Object.keys(split).length)))
    return {};
  return reconciledTraffic(row);
}

// A revised Discovery instance can legitimately take only one counter to zero.
// Keep the pair and its sources together, even across a delayed refresh.
export function mergeDiscovery(prev: AnalyticsDay, inc: AnalyticsDay, today = berlinDay()) {
  const date = ({ discoveryProcessed: d, day }: AnalyticsDay) =>
    isCalendarDay(d) && d >= day && d <= today ? d : "";
  const a = date(prev), b = date(inc);
  // A dated row with neither traffic nor Discovery coverage marks conflicting
  // positive totals. Only a strictly newer positive snapshot can settle it.
  const priorEvidence = prev.impressions > 0 || prev.pageViews > 0 || (!!a && !prev.discoveryReported);
  const incomingEvidence = inc.impressions > 0 || inc.pageViews > 0 || (!!b && !inc.discoveryReported);
  const left = reconciledTraffic(prev), right = reconciledTraffic(inc);
  const valid = inc.day === prev.day &&
    [inc.impressions, inc.pageViews].every(n => Number.isSafeInteger(n) && n >= 0) &&
    (inc.discoveryProcessed === undefined || b !== "") &&
    (inc.trafficBySource === undefined || right !== undefined);
  if (valid && a && a === b && priorEvidence && incomingEvidence) {
    if (prev.impressions !== inc.impressions || prev.pageViews !== inc.pageViews) {
      return { impressions: 0, pageViews: 0, discoveryReported: undefined, discoveryProcessed: a,
        trafficBySource: undefined, searchDiscoveryByCountry: undefined };
    }
    // Keep an agreed pair without a source breakdown when only the sources
    // conflict. A replay of either tied delivery must not restore the split.
    const agree = [...SOURCE_TYPES].every(k => left?.[k]?.impressions === right?.[k]?.impressions &&
      left?.[k]?.pageViews === right?.[k]?.pageViews);
    return { impressions: prev.impressions, pageViews: prev.pageViews, discoveryReported: prev.discoveryReported,
      discoveryProcessed: a, trafficBySource: agree ? left : undefined,
      searchDiscoveryByCountry: agree ? tiedCountries(discoveryCountries(prev), discoveryCountries(inc), (x, y) =>
        x.impressions === y.impressions && x.pageViews === y.pageViews && x.productViews === y.productViews) : undefined };
  }
  // An all-zero delivery can be an age-out. A legacy row without a report
  // marker cannot substantiate a downward revision of either counter to zero.
  const newer = a || b ? b > a : inc.discoveryReported === true || (inc.impressions > 0 && inc.pageViews > 0);
  const replace = valid && (priorEvidence === incomingEvidence ? newer : incomingEvidence);
  const winner = replace ? inc : prev;
  return {
    impressions: winner.impressions, pageViews: winner.pageViews,
    discoveryReported: winner.discoveryReported, discoveryProcessed: (replace ? b : a) || undefined,
    trafficBySource: replace ? right : left,
    searchDiscoveryByCountry: discoveryCountries(winner),
  };
}

// Discovery alone cannot confirm a zero, even when a later date has a
// Downloads report. Apply the same rule to a day merged across refreshes.
export function guardDisputedDay(row: AnalyticsDay) {
  if (!row.downloadsProcessed && !row.downloads) row.downloadsPending = true;
  if (row.searchDiscoveryByCountry === undefined) delete row.searchDiscoveryByCountry;
  if (row.searchDownloadsByCountry === undefined) delete row.searchDownloadsByCountry;
  if (row.searchDownloadPagesByCountry === undefined) delete row.searchDownloadPagesByCountry;
  return row;
}

function reconcileDays(rows: Record<string, AnalyticsDay>) {
  for (const row of Object.values(rows)) {
    if (!reconciledTraffic(row)) delete row.trafficBySource;
    if (!reconciledSearchPages(row)) delete row.searchDownloadPages;
    if (row.searchDiscoveryByCountry !== undefined) row.searchDiscoveryByCountry = discoveryCountries(row);
    if (row.searchDownloadsByCountry !== undefined) row.searchDownloadsByCountry = downloadCountries(row);
    if (row.searchDownloadPagesByCountry !== undefined) row.searchDownloadPagesByCountry = downloadPageCountries(row);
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
export const DOWNLOAD_TYPES: ReadonlySet<string> = new Set(["First-time download", "Redownload", "Manual update", "Auto-update", "Restore"]);
const DISCOVERY = "App Store Discovery and Engagement Standard";

// One ONGOING DAILY report produces many instances, each restating a rolling window of recent
// dates — so the SAME calendar date appears in several instances. Summing every instance
// double-counts those dates (the NetGuard 26-vs-13 bug). Per report, take each date from its
// NEWEST instance only; segments WITHIN an instance are non-overlapping partitions and are
// still summed. The two report shapes write disjoint fields (downloads/bySource vs
// impressions/pageViews), so merging per date across reports stays correct.
export function parseAnalyticsGroups(groups: AnalyticsCsvGroup[], appId?: string): Record<string, AnalyticsDay> {
  const byReport = new Map<string, AnalyticsCsvGroup[]>();
  const today = berlinDay();
  for (const g of groups) {
    if (!isCalendarDay(g.processingDate) || g.processingDate > today) continue;
    const list = byReport.get(g.report);
    if (list) list.push(g); else byReport.set(g.report, [g]);
  }
  const acc: Record<string, AnalyticsDay> = {};
  let invalid = false;
  for (const [report, insts] of byReport) {
    const newestFirst = [...insts].sort((a, b) => b.processingDate.localeCompare(a.processingDate));
    for (const inst of newestFirst) {
      const delivery = parseInstance(inst.segments, report, appId);
      invalid ||= !!delivery.invalid;
      const { downloads, traffic } = delivery;
      for (const [day, row] of Object.entries(report === DOWNLOADS ? downloads : traffic)) {
        if (!row || day > inst.processingDate) continue;
        if (report === DOWNLOADS) {
          row.downloadsProcessed = inst.processingDate;
          const current = acc[day] ??= emptyDay(day);
          Object.assign(current, mergeDownloads(current, row, today));
          continue;
        }
        row.discoveryProcessed = inst.processingDate;
        row.trafficBySource = reconciledTraffic(row);
        const current = acc[day] ??= emptyDay(day);
        Object.assign(current, mergeDiscovery(current, row, today));
      }
    }
  }
  // A structurally invalid response for the requested app is a sync error.
  // Valid header-only reports and genuine publication lag remain empty.
  if (appId && invalid && Object.keys(acc).length === 0) throw Error("No valid daily analytics deliveries");
  for (const row of Object.values(acc)) guardDisputedDay(row);
  return reconcileDays(acc);
}

function mergeDayInto(acc: Record<string, AnalyticsDay>, d: AnalyticsDay): void {
  const t = (acc[d.day] ??= emptyDay(d.day));
  if (d.discoveryReported) t.discoveryReported = true;
  if (d.searchDiscoveryByCountry !== undefined) t.searchDiscoveryByCountry = d.searchDiscoveryByCountry;
  t.impressions += d.impressions;
  t.pageViews += d.pageViews;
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

function parseInstance(chunks: string[], report?: string, appId?: string): {
  downloads: ReportDays; traffic: ReportDays; invalid?: boolean;
} {
  const downloads: ReportDays = {}, traffic: ReportDays = {};
  for (const text of chunks) {
    // Without a date we cannot isolate the damage to one part of the report.
    if (mergeChunkInto(downloads, traffic, text, report, appId) === "undated")
      return { downloads: {}, traffic: {}, invalid: true };
  }
  return { downloads, traffic, invalid: Object.values(downloads).includes(null) || Object.values(traffic).includes(null) };
}

function mergeChunkInto(
  downloads: ReportDays, traffic: ReportDays, text: string, report?: string, appId?: string,
): "undated" | void {
  if (!text || !text.trim()) return report ? "undated" : undefined;
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const delim = lines[0].includes("\t") ? "\t" : ",";
  const { cells: header, valid: validHeader } = parseLine(lines[0], delim);
  const idx = (name: string) => header.indexOf(name);
  const iApp = idx("App Apple Identifier");
  if (appId !== undefined && iApp < 0) return "undated";
  const iDate = idx("Date");
  const iCounts = idx("Counts");
  const iDownloadType = idx("Download Type");
  const iEvent = idx("Event");
  const iSource = idx("Source Type");
  const iPage = idx("Page Type");
  const iCountry = idx("Territory");
  const kind = report ?? (iDownloadType >= 0 ? DOWNLOADS : iEvent >= 0 ? DISCOVERY : undefined);
  if (kind !== DOWNLOADS && kind !== DISCOVERY) return;
  const days = kind === DOWNLOADS ? downloads : traffic;
  const iType = kind === DOWNLOADS ? iDownloadType : iEvent;
  const validColumns = validHeader && iType >= 0 && iCounts >= 0 && new Set(header).size === header.length &&
    (kind === DOWNLOADS ? iEvent < 0 : iDownloadType < 0);
  if (report && lines.length === 1 && (!validColumns || iDate < 0)) return "undated";
  for (let i = 1; i < lines.length; i++) {
    const { cells, valid } = parseLine(lines[i], delim);
    if (appId !== undefined && cells[iApp] !== appId) return "undated";
    const day = cells[iDate];
    if (!isCalendarDay(day)) {
      if (report) return "undated";
      continue;
    }
    if (days[day] === null) continue;
    const type = cells[iType]?.trim();
    if (!validColumns || !valid || cells.length !== header.length || !type ||
        (kind === DOWNLOADS && !DOWNLOAD_TYPES.has(type))) {
      days[day] = null;
      continue;
    }
    if (kind === DISCOVERY && type !== "Impression" && type !== "Page view") continue;
    const n = parseCount(cells[iCounts]);
    if (n === undefined) {
      days[day] = null;
      continue;
    }
    const update = kind === DOWNLOADS && type !== "First-time download";
    if (update && n === 0) continue;
    const metric = kind === DOWNLOADS ? "downloads" : type === "Impression" ? "impressions" : "pageViews";
    const d = (days[day] ??= emptyDay(day));
    if (kind === DOWNLOADS && iPage >= 0) d.searchDownloadPages ??= { list: 0, product: 0, other: 0 };
    if (update) continue;
    if (!Number.isSafeInteger(d[metric] + n)) {
      days[day] = null;
      continue;
    }
    if (kind === DISCOVERY) d.discoveryReported = true;
    if (n === 0) continue;
    d[metric] += n;
    const source = cells[iSource]?.trim();
    if (!SOURCE_TYPES.has(source)) continue;
    const page = cells[iPage]?.trim();
    if (metric === "downloads") {
      d.bySource[source] = (d.bySource[source] ?? 0) + n;
      if (source === SEARCH && page && d.searchDownloadPages) {
        const key = page === "No page" ? "list" : page === "Product page" ? "product" : "other";
        d.searchDownloadPages[key] += n;
        const country = cells[iCountry];
        if (COUNTRY.test(country)) {
          const totals = d.searchDownloadPagesByCountry ??= {};
          const pages = totals[country] ??= { list: 0, product: 0, other: 0 };
          pages[key] += n;
        }
      }
    } else trafficBucket(d, source)[metric] += n;
    if (source !== SEARCH || iCountry < 0) continue;
    const country = cells[iCountry];
    if (metric === "downloads") {
      if (!COUNTRY.test(country)) d.searchDownloadsByCountry = null;
      else if (d.searchDownloadsByCountry !== null) {
        const totals = d.searchDownloadsByCountry ??= {};
        totals[country] = (totals[country] ?? 0) + n;
      }
    } else if (!COUNTRY.test(country) || (metric === "pageViews" && !page)) {
      d.searchDiscoveryByCountry = null;
    } else if (d.searchDiscoveryByCountry !== null) {
      const totals = d.searchDiscoveryByCountry ??= {};
      const bucket = totals[country] ??= { impressions: 0, pageViews: 0, productViews: 0 };
      bucket[metric] += n;
      if (metric === "pageViews" && page === "Product page") bucket.productViews += n;
    }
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
