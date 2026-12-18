import { isCalendarDay } from "@/lib/countFrom";
import { addDays, rowsInMonth } from "@/lib/dates";
import { reconciledTraffic } from "@/lib/sources/analytics";
import { analyticsPath, ratingsPath, type AnalyticsDay, type RatingPoint } from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";
import { releaseContext } from "./anomaly";
import type { AppInsight } from "./engine";
import { diagnoseFunnel, funnelThrough, funnelWeeks } from "./funnel";

const channels = [
  ["App referrer", "App referrals"], ["App Store search", "Search"],
  ["App Store browse", "Browse"], ["Web referrer", "Web referrals"],
];
const format = (count: number) => count.toLocaleString("en-US");

function sourceTotals(week: AnalyticsDay[]) {
  const sources = new Map<string, number>();
  for (const row of week) {
    if (!row.bySource) return;
    let total = 0;
    for (const [source, count] of Object.entries(row.bySource)) {
      if (!Number.isSafeInteger(count) || count < 0) return;
      total += count;
      sources.set(source, (sources.get(source) ?? 0) + count);
    }
    if (total !== row.downloads) return;
  }
  return sources;
}

// Each store chart counts events. A page view from a referral can arrive
// without a search impression, and a download can bypass the product page.
export function sourceNote(rows: AnalyticsDay[], snapshotDay: string, saved: AppInsight["funnel"]) {
  const through = funnelThrough(snapshotDay);
  if (!saved.rates || !saved.comparison || saved.comparison.through !== through || saved.leak === "none") return;
  const start = addDays(through, -13);
  const days = rows.filter(r => r.day >= start && r.day <= through)
    .sort((a, b) => a.day.localeCompare(b.day));
  const { funnelToday: now, funnelBaseline: prior } = funnelWeeks(days, snapshotDay);
  if (!now || !prior) return;
  // A refresh batch can be newer than the saved insight. Never attach numbers
  // to a different set of totals, even if the alert retained its title.
  const check = diagnoseFunnel(now, prior, through);
  const trafficCounts = saved.comparison.traffic;
  if (trafficCounts) {
    if (trafficCounts.views !== now.pageViews || trafficCounts.impressions !== now.impressions ||
        trafficCounts.priorViews !== prior.pageViews || trafficCounts.priorImpressions !== prior.impressions) return;
  } else if (!now.pageViews || !prior.pageViews || !now.downloads || !prior.downloads) {
    // Older snapshots stored only rates. A zero numerator loses the denominator.
    return;
  }
  if (check.leak !== saved.leak || now.downloads !== saved.comparison.downloads ||
      prior.downloads !== saved.comparison.baselineDownloads ||
      (Object.keys(check.rates) as (keyof typeof check.rates)[]).some(k => check.rates[k] !== saved.rates[k])) return;
  const text = [
    `Views ${format(prior.pageViews)} → ${format(now.pageViews)}. Impressions ${format(prior.impressions)} → ${format(now.impressions)}.`,
  ];
  const first = sourceTotals(days.slice(0, 7)), last = sourceTotals(days.slice(7));
  if (first && last) {
    const losses = channels.map(([name, label]) => ({
      label, before: first.get(name) ?? 0, after: last.get(name) ?? 0,
    })).filter(r => r.before > r.after)
      .sort((a, b) => (b.before - b.after) - (a.before - a.after));
    if (losses.length) text.push("First downloads declined in these channels · " + losses.slice(0, 2).map(
      r => `${r.label} ${format(r.before)} → ${format(r.after)}`,
    ).join(" · ") + ".");
  }
  const traffic = days.map(reconciledTraffic);
  if (traffic.every(t => t !== undefined)) {
    const search = traffic.map(t => t["App Store search"]?.impressions ?? 0);
    const total = (week: number[]) => week.reduce((a, b) => a + b, 0);
    const before = total(search.slice(0, 7)), after = total(search.slice(7));
    if (before !== after) text.push(`Search impressions ${format(before)} → ${format(after)}.`);
  }
  return text.join(" ");
}

type Reader = Pick<Store, "readJson">;

// Only enrich flagged apps. Dashboard reads use a single repository snapshot.
// Missing evidence should never prevent the rest of the dashboard from loading.
export async function addAlertContext(store: Reader, id: string, day: string, insight: AppInsight) {
  if (!isCalendarDay(day) || !/^\d+$/.test(id)) return;
  const months = [...new Set([day.slice(0, 7), addDays(day, -16).slice(0, 7)])];
  async function rows<T extends { day: string }>(path: (appId: string, day: string) => string) {
    const files = await Promise.all(months.map(async month => {
      const file = await store.readJson<T[]>(path(id, month + "-01"), []);
      return rowsInMonth(file, month).filter(r => isCalendarDay(r?.day));
    }));
    return files.flat().filter(r => r.day <= day && (!insight.countFrom || r.day >= insight.countFrom));
  }
  if (insight.anomaly?.cause) {
    const ratings = await rows<RatingPoint>(ratingsPath).catch(() => []);
    const releases = ratings.flatMap(r =>
      r.release && isCalendarDay(r.release.date) && r.release.date <= r.day
        ? [r.release] : []);
    if (insight.anomaly.release) releases.push(insight.anomaly.release);
    insight.anomaly = { ...insight.anomaly, ...releaseContext(insight.anomaly.day, releases, insight.countFrom) };
  }
  if (insight.funnel.comparison && insight.funnel.leak !== "none") {
    const analytics = await rows<AnalyticsDay>(analyticsPath).catch(() => []);
    const note = sourceNote(analytics, day, insight.funnel);
    if (note) insight.funnel = { ...insight.funnel, message: insight.funnel.message + " " + note };
  }
}
