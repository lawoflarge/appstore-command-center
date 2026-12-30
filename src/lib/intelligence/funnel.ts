import { isCalendarDay } from "@/lib/countFrom";
import { reconciledTraffic, sourceTotals } from "@/lib/sources/analytics";
import type { AnalyticsDay } from "@/lib/store/paths";
import { addDays, dayRange } from "@/lib/dates";

export interface SearchWeek {
  impressions: number;
  downloads: number;
}

export type FunnelStage = {
  impressions: number; pageViews: number; downloads: number;
  search?: SearchWeek;
}

export interface NextCheck {
  destination: "referrals" | "markets" | "app";
  recommendation: string;
  checkPageTest?: true;
}
export interface FunnelDiagnosis {
  leak: "impression_to_pageView" | "pageView_to_install" | "search_visibility" | "none";
  nextCheck?: NextCheck;
  message: string;
  rates: { ipv: number | null; pvd: number | null; baselineIpv: number | null; baselinePvd: number | null };
  comparison?: {
    through: string; downloads: number; baselineDownloads: number;
    search?: { prior: SearchWeek; current: SearchWeek };
    traffic?: { views: number; impressions: number; priorViews: number; priorImpressions: number };
  };
}

// Apple's daily Discovery report can take three days to settle. Report dates
// are day keys, even when the operator's Berlin week crosses a clock change.
export const funnelThrough = (day: string) => addDays(day, -3);

type FunnelDay = FunnelStage & { day: string; downloadsPending?: boolean; discoveryReported?: boolean } &
  Partial<Pick<AnalyticsDay, "downloadsProcessed" | "discoveryProcessed" | "trafficBySource" | "bySource">>;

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

export function hasFunnelCoverage(row: FunnelDay) {
  return !row.downloadsPending && hasDiscoveryCoverage(row);
}

export function funnelWeeks(rows: FunnelDay[], day: string) {
  const end = funnelThrough(day);
  const days = dayRange(addDays(end, -13), end);
  const window = rows.filter(r => r.day >= days[0] && r.day <= end)
    .sort((a, b) => a.day.localeCompare(b.day));
  if (window.length !== days.length || window.some((r, i) => r.day !== days[i] || !hasFunnelCoverage(r))) {
    return { funnelToday: null, funnelBaseline: null };
  }
  function sum(week: FunnelDay[]): FunnelStage {
    const totals = week.reduce((t, r) => ({
      impressions: t.impressions + r.impressions,
      pageViews: t.pageViews + r.pageViews,
      downloads: t.downloads + r.downloads,
    }), { impressions: 0, pageViews: 0, downloads: 0 });
    const search = { impressions: 0, downloads: 0 };
    for (const row of week) {
      // A Discovery row in a quiet week is insufficient evidence of zero downloads.
      if (!row.bySource || !row.downloadsProcessed ||
          !deliveredBy(row.day, row.downloadsProcessed, day) || !deliveredBy(row.day, row.discoveryProcessed, day)) return totals;
      const traffic = reconciledTraffic(row);
      const sources = sourceTotals([{ downloads: row.downloads, bySource: row.bySource }]);
      if (!traffic || !sources) return totals;
      search.impressions += traffic["App Store search"]?.impressions ?? 0;
      search.downloads += sources.get("App Store search") ?? 0;
    }
    return { ...totals, search };
  }
  return { funnelToday: sum(window.slice(7)), funnelBaseline: sum(window.slice(0, 7)) };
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
  const comparison = {
    through, downloads: today.downloads, baselineDownloads: baseline.downloads,
    traffic: { views: today.pageViews, impressions: today.impressions,
      priorViews: baseline.pageViews, priorImpressions: baseline.impressions },
  };
  const summary = `Week through ${through}. First downloads went from ${baseline.downloads} to ${today.downloads}.`;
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
    const current = today.search, prior = baseline.search;
    if (current && prior && current.downloads + 1 < prior.downloads &&
        4 * (current.impressions + 1) <= 3 * prior.impressions) {
      return { leak: "search_visibility", rates, comparison: { ...comparison, search: { prior, current } },
        message: summary + " Search impressions " + prior.impressions + " → " + current.impressions + "." };
    }
  }
  return { leak: "none", rates, comparison, message: summary };
}
