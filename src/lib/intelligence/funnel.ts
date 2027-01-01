import { isCalendarDay } from "@/lib/countFrom";
import { reconciledSearchPages, reportedTraffic, sourceTotals } from "@/lib/sources/analytics";
import type { AnalyticsDay } from "@/lib/store/paths";
import { addDays, berlinDay, dayRange } from "@/lib/dates";

export interface SearchWeek {
  impressions: number;
  downloads: number;
}

type Counts = { prior: number; current: number };
export type WeekdayPair = Counts & { day: string; search?: Counts; browse?: Counts };

function weekdayPair(prior: FunnelDay, current: FunnelDay): WeekdayPair {
  const pair: WeekdayPair = { day: current.day, prior: prior.downloads, current: current.downloads };
  const split = (row: FunnelDay) => row.downloadsProcessed && row.bySource
    ? sourceTotals([{ downloads: row.downloads, bySource: row.bySource }]) : undefined;
  const before = split(prior), after = split(current);
  if (before && after) {
    const channel = (name: string) => ({ prior: before.get(name) ?? 0, current: after.get(name) ?? 0 });
    pair.search = channel("App Store search");
    pair.browse = channel("App Store browse");
  }
  return pair;
}

type MatchedDownloads = Counts & {
  days: number;
  otherSources?: { browse: Counts; app: Counts; web: Counts; other: Counts };
  search?: {
    impressions?: Counts;
    downloads?: Counts;
    pages?: { list: Counts; product: Counts; other: Counts };
  };
};

type TrafficSources = NonNullable<AnalyticsDay["trafficBySource"]>;

export type FunnelStage = {
  trafficSources?: TrafficSources;
  impressions: number; pageViews: number; downloads: number;
  downloadDays?: number;
  matched?: MatchedDownloads;
  searchImpressions?: number;
  search?: SearchWeek;
  searchWeekdays?: { through: string; lower: number; largestLoss: number };
}

export interface NextCheck {
  destination: "referrals" | "markets" | "app";
  metric?: "impressions" | "downloads";
  recommendation: string;
}
export interface FunnelDiagnosis {
  leak: "impression_to_pageView" | "pageView_to_install" | "search_visibility" | "search_downloads" | "none";
  nextCheck?: NextCheck;
  message: string;
  rates: { ipv: number | null; pvd: number | null; baselineIpv: number | null; baselinePvd: number | null };
  comparison?: {
    through: string; downloads: number; baselineDownloads: number;
    /** Absent on snapshots from before the two reports were checked separately. */
    coverage?: { prior: number; current: number };
    matched?: MatchedDownloads;
    search?: { prior: SearchWeek; current: SearchWeek };
    traffic?: {
      views: number; impressions: number; priorViews: number; priorImpressions: number;
      search?: { prior: number; current: number };
      sources?: { prior: TrafficSources; current: TrafficSources };
    };
  };
}

// Apple's daily Discovery report can take three days to settle. Report dates
// are day keys, even when the operator's Berlin week crosses a clock change.
export const funnelThrough = (day: string) => addDays(day, -3);

type FunnelDay = FunnelStage & { day: string; downloadsPending?: boolean; discoveryReported?: boolean } &
  Partial<Pick<AnalyticsDay, "downloadsProcessed" | "discoveryProcessed" | "trafficBySource" | "bySource" | "searchDownloadPages">>;

// Older rows did not record processing dates. Explicit markers must agree
// with both the event date and the dashboard date before we add detail.
export function deliveredBy(day: string, marker: string | undefined, snapshot: string) {
  return marker === undefined || (isCalendarDay(marker) && marker >= day && marker <= snapshot);
}

// Older rows have no marker. Only positive traffic distinguishes them from
// the default zeros initialized by a download report alone.
export function hasDiscoveryCoverage(row: FunnelDay) {
  return row.discoveryReported === true || row.impressions > 0 || row.pageViews > 0;
}

export function reportedDiscovery(row: FunnelDay, snapshot: string) {
  return isCalendarDay(row.day) && row.day <= snapshot && hasDiscoveryCoverage(row) &&
    deliveredBy(row.day, row.discoveryProcessed, snapshot);
}

export function hasFunnelCoverage(row: FunnelDay, snapshot = berlinDay()) {
  return reportedDownloads(row, snapshot) && reportedDiscovery(row, snapshot);
}

// A Discovery row starts at zero downloads. An actual zero needs a dated
// Downloads report. A positive count is evidence even on an older row.
export function reportedDownloads(row: Pick<FunnelDay, "day" | "downloads" | "downloadsPending" | "downloadsProcessed">, day: string) {
  return isCalendarDay(row.day) && row.day <= day && !row.downloadsPending && Number.isSafeInteger(row.downloads) && row.downloads >= 0 &&
    deliveredBy(row.day, row.downloadsProcessed, day) && (row.downloads > 0 || !!row.downloadsProcessed);
}

export function weeklyCoverage(funnel: FunnelDiagnosis) {
  const counts = funnel.comparison?.coverage;
  if (!counts) return "waiting";
  return counts.prior === 7 && counts.current === 7 ? "complete" : "partial";
}

// Each breakdown must cover every paired weekday. Discovery and Downloads
// arrive independently, so a missing split can only suppress its own metric.
function matchedDownloads(prior: FunnelDay[], current: FunnelDay[]): MatchedDownloads | undefined {
  const days = prior.length;
  const rows = [...prior, ...current];
  const sum = (values: number[]) => values.reduce((n, value) => n + value, 0);
  const counts = (values: number[]) => ({ prior: sum(values.slice(0, days)), current: sum(values.slice(days)) });
  const safe = (pair: Counts) => Number.isSafeInteger(pair.prior) && Number.isSafeInteger(pair.current);
  const matched: MatchedDownloads = { days, ...counts(rows.map(r => r.downloads)) };
  if (!safe(matched)) return;
  if (!days) return matched;

  const traffic = rows.map(reportedTraffic);
  if (traffic.every(t => t !== undefined)) {
    const impressions = counts(traffic.map(t => t["App Store search"]?.impressions ?? 0));
    if (safe(impressions)) matched.search = { impressions };
  }

  // A legacy positive counts toward the total but cannot verify the source.
  const dated = rows.flatMap(({ downloadsProcessed, downloads, bySource, searchDownloadPages }) =>
    downloadsProcessed && bySource ? [{ downloads, bySource, searchDownloadPages }] : []);
  if (dated.length !== rows.length) return matched;
  const first = sourceTotals(dated.slice(0, days)), last = sourceTotals(dated.slice(days));
  if (!first || !last) return matched;
  // Each reconciled source and page count is bounded by the safe total above.
  matched.search ??= {};
  const channel = (name: string) => ({ prior: first.get(name) ?? 0, current: last.get(name) ?? 0 });
  const other = (sources: Map<string, number>) =>
    (sources.get("Institutional purchase") ?? 0) + (sources.get("Unavailable") ?? 0);
  matched.search.downloads = channel("App Store search");
  matched.otherSources = {
    browse: channel("App Store browse"), app: channel("App referrer"), web: channel("Web referrer"),
    other: { prior: other(first), current: other(last) },
  };
  const pages = dated.map(reconciledSearchPages);
  if (pages.every(p => p !== undefined)) matched.search.pages = {
    list: counts(pages.map(p => p.list)), product: counts(pages.map(p => p.product)), other: counts(pages.map(p => p.other)),
  };
  return matched;
}

/** Download evidence when the separate two-week Discovery window is incomplete. */
export type DownloadWindow = Pick<NonNullable<FunnelDiagnosis["comparison"]>,
  "through" | "downloads" | "baselineDownloads" | "coverage" | "matched">;

export function funnelWeeks(rows: FunnelDay[], day: string): {
  funnelToday: FunnelStage | null;
  funnelBaseline: FunnelStage | null;
  weekdayPairs?: WeekdayPair[];
  downloadWindow?: DownloadWindow;
} {
  const end = funnelThrough(day);
  const days = dayRange(addDays(end, -13), end);
  const window = rows.filter(r => r.day >= days[0] && r.day <= end)
    .sort((a, b) => a.day.localeCompare(b.day));
  const pending = { funnelToday: null, funnelBaseline: null };
  const calendar = new Map(window.map(row => [row.day, row]));
  if (calendar.size !== window.length || window.some(r => !days.includes(r.day) ||
      (r.downloadsPending && (r.downloads !== 0 || r.downloadsProcessed !== undefined)) ||
      !deliveredBy(r.day, r.downloadsProcessed, day))) return pending;

  // Match by date before checking Discovery. A missing row must never shift
  // later dates, and a missing traffic file cannot erase two download reports.
  const earlier: FunnelDay[] = [], later: FunnelDay[] = [];
  for (let i = 0; i < 7; i++) {
    const a = calendar.get(days[i]), b = calendar.get(days[i + 7]);
    if (a && b && reportedDownloads(a, day) && reportedDownloads(b, day)) {
      earlier.push(a);
      later.push(b);
    }
  }
  const weekdayPairs = later.map((row, i) => weekdayPair(earlier[i], row));
  const matched = matchedDownloads(earlier, later);
  if (window.length !== days.length || window.some(row => !reportedDiscovery(row, day))) {
    if (!weekdayPairs.length) return pending;
    const reported = window.filter(r => reportedDownloads(r, day));
    const prior = reported.filter(r => r.day < days[7]);
    const current = reported.filter(r => r.day >= days[7]);
    const total = (rows: FunnelDay[]) => rows.reduce((n, r) => n + r.downloads, 0);
    // This fallback can include rows whose Discovery delivery is still pending.
    if (matched?.search) delete matched.search.impressions;
    const downloadWindow: DownloadWindow = {
      through: end, baselineDownloads: total(prior), downloads: total(current),
      coverage: { prior: prior.length, current: current.length },
      matched: matched?.days === 7 && matched.otherSources
        ? matched : { days: later.length, prior: total(earlier), current: total(later) },
    };
    return { ...pending, weekdayPairs, downloadWindow };
  }
  function sum(week: FunnelDay[]): FunnelStage {
    const totals: FunnelStage = week.reduce((t, r) => ({
      impressions: t.impressions + r.impressions,
      pageViews: t.pageViews + r.pageViews,
      downloads: t.downloads + r.downloads,
    }), { impressions: 0, pageViews: 0, downloads: 0 });
    totals.downloadDays = week.filter(row => reportedDownloads(row, day)).length;
    const traffic = week.map(reportedTraffic);
    if (!traffic.every(t => t !== undefined)) return totals;
    totals.searchImpressions = traffic.reduce((n, t) => n + (t["App Store search"]?.impressions ?? 0), 0);
    // Discovery arrives separately. Keep its source counts even while Downloads lag.
    if (week.every(row => row.discoveryProcessed)) {
      const bySource: TrafficSources = {};
      for (const day of traffic) {
        for (const [source, counts] of Object.entries(day)) {
          const total = bySource[source] ??= { impressions: 0, pageViews: 0 };
          total.impressions += counts.impressions;
          total.pageViews += counts.pageViews;
        }
      }
      totals.trafficSources = bySource;
    }
    // Search alerts additionally require a fully dated and reconciled split.
    if (!week.every((row): row is FunnelDay & Pick<AnalyticsDay, "bySource"> =>
        !!row.downloadsProcessed && !!row.bySource)) return totals;
    const sources = sourceTotals(week.map(({ downloads, bySource }) => ({ downloads, bySource })));
    if (sources) totals.search = {
      impressions: totals.searchImpressions, downloads: sources.get("App Store search") ?? 0,
    };
    return totals;
  }
  const prior = window.slice(0, 7), current = window.slice(7);
  const funnelToday = sum(current), funnelBaseline = sum(prior);
  // Keep the source breakdown when the last missing day arrives.
  if (later.length < 7 || matched?.otherSources) funnelToday.matched = matched;
  if (funnelToday.downloadDays === 7 && funnelBaseline.downloadDays === 7 &&
      funnelToday.search && funnelBaseline.search) {
    const losses = weekdayPairs.flatMap(p => p.search ? [p.search.prior - p.search.current] : []);
    if (losses.length === 7) funnelToday.searchWeekdays = {
      through: end, lower: losses.filter(loss => loss > 0).length, largestLoss: Math.max(...losses),
    };
  }
  return { funnelToday, funnelBaseline, weekdayPairs };
}

export function pendingFunnel(): FunnelDiagnosis {
  return {
    leak: "none", message: "Waiting for two full weeks of downloads and store traffic.",
    rates: { ipv: null, pvd: null, baselineIpv: null, baselinePvd: null },
  };
}

const ratio = (count: number, total: number) => total > 0 ? count / total : null;

// These are event ratios. A direct download need not have a prior page view.
// Keep the 25% investigation threshold only if one more event would not erase it.
function drop(count: number, total: number, priorCount: number, priorTotal: number) {
  if (priorCount <= 0 || priorTotal <= 0 || total <= 0) return 0;
  if (4 * (count + 1) * priorTotal > 3 * priorCount * total) return 0;
  return 1 - (count * priorTotal) / (total * priorCount);
}

export function diagnoseFunnel(
  today: FunnelStage | null, baseline: FunnelStage | null, through: string,
): FunnelDiagnosis {
  if (!today || !baseline) return pendingFunnel();
  const ipv = ratio(today.pageViews, today.impressions);
  const pvd = ratio(today.downloads, today.pageViews);
  const baselineIpv = ratio(baseline.pageViews, baseline.impressions);
  const baselinePvd = ratio(baseline.downloads, baseline.pageViews);
  const rates = { ipv, pvd, baselineIpv, baselinePvd };
  const coverage = { prior: baseline.downloadDays ?? 7, current: today.downloadDays ?? 7 };
  const comparison = {
    coverage, through, downloads: today.downloads, baselineDownloads: baseline.downloads, matched: today.matched,
    traffic: { views: today.pageViews, impressions: today.impressions,
      priorViews: baseline.pageViews, priorImpressions: baseline.impressions,
      sources: baseline.trafficSources && today.trafficSources
        ? { prior: baseline.trafficSources, current: today.trafficSources } : undefined,
      search: baseline.searchImpressions !== undefined && today.searchImpressions !== undefined
        ? { prior: baseline.searchImpressions, current: today.searchImpressions } : undefined },
  };
  if (coverage.prior < 7 || coverage.current < 7) {
    return {
      comparison, leak: "none",
      rates: { ...rates, pvd: null, baselinePvd: null },
      message: `Week through ${through}. Apple reported downloads on ${coverage.prior} of 7 days in the prior week and ${coverage.current} of 7 days in the latest week. Compare traffic while downloads are incomplete.`,
    };
  }
  const summary = `Week through ${through}. First downloads went from ${baseline.downloads} to ${today.downloads}.`;
  const current = today.search, prior = baseline.search;
  if (today.downloads + 1 < baseline.downloads) {
    const viewsDrop = drop(today.pageViews, today.impressions, baseline.pageViews, baseline.impressions);
    const downloadDrop = drop(today.downloads, today.pageViews, baseline.downloads, baseline.pageViews);
    if (downloadDrop > 0 && downloadDrop >= viewsDrop && pvd != null && baselinePvd != null) {
      return { leak: "pageView_to_install", rates, comparison,
        message: `${summary} ${(pvd * 100).toFixed(1)} first downloads per 100 page views, down from ${(baselinePvd * 100).toFixed(1)}.` };
    }
    if (viewsDrop > 0 && ipv != null && baselineIpv != null) {
      return { leak: "impression_to_pageView", rates, comparison,
        message: `${summary} ${(ipv * 100).toFixed(1)} page views per 100 impressions, down from ${(baselineIpv * 100).toFixed(1)}.` };
    }
    // A large loss of visibility can leave both ratios unchanged. Use the same
    // 25% threshold and one-event margin, with fewer first downloads from Search.
    if (current && prior && current.downloads + 1 < prior.downloads &&
        4 * (current.impressions + 1) <= 3 * prior.impressions) {
      return { leak: "search_visibility", rates, comparison: { ...comparison, search: { prior, current } },
        message: summary + " Search impressions " + prior.impressions + " → " + current.impressions + "." };
    }
  }
  // Other sources can offset a Search decline. Removing its largest daily
  // loss leaves the smallest decline among all seven six-day comparisons.
  const weekdays = today.searchWeekdays;
  if (current && prior && weekdays?.through === through &&
      [prior.downloads, current.downloads, baseline.downloads, today.downloads].every(Number.isSafeInteger)) {
    const loss = prior.downloads - current.downloads;
    const remaining = loss - weekdays.largestLoss;
    if (loss - 1 >= Math.ceil(prior.downloads / 4) && remaining > 0) {
      return { leak: "search_downloads", rates, comparison: { ...comparison, search: { prior, current } },
        message: `${summary} Search first downloads ${prior.downloads} → ${current.downloads}. They fell on ${weekdays.lower} of 7 weekdays. Excluding any one weekday leaves at least ${remaining} fewer.` };
    }
  }
  return { leak: "none", rates, comparison, message: summary };
}
