import { addDays, dayRange } from "@/lib/dates";

export interface FunnelStage { impressions: number; pageViews: number; downloads: number }
export interface FunnelDiagnosis {
  leak: "impression_to_pageView" | "pageView_to_install" | "none";
  message: string;
  rates: { ipv: number | null; pvd: number | null; baselineIpv: number | null; baselinePvd: number | null };
  comparison?: {
    through: string; downloads: number; baselineDownloads: number;
    traffic?: { views: number; impressions: number; priorViews: number; priorImpressions: number };
  };
}

// Apple's daily Discovery report can take three days to settle. Report dates
// are day keys, even when the operator's Berlin week crosses a clock change.
export const funnelThrough = (day: string) => addDays(day, -3);

type FunnelDay = FunnelStage & { day: string; downloadsPending?: boolean; discoveryReported?: boolean };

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
    return week.reduce((t, r) => ({
      impressions: t.impressions + r.impressions,
      pageViews: t.pageViews + r.pageViews,
      downloads: t.downloads + r.downloads,
    }), { impressions: 0, pageViews: 0, downloads: 0 });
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
  }
  return { leak: "none", rates, comparison, message: summary };
}
