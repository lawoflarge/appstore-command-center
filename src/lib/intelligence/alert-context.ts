import { isCalendarDay } from "@/lib/countFrom";
import { addDays, rowsInMonth } from "@/lib/dates";
import { reconciledSearchPages, reconciledTraffic, sourceTotals } from "@/lib/sources/analytics";
import { analyticsPath, ratingsPath, type AnalyticsDay, type RatingPoint } from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";
import { releaseContext } from "./anomaly";
import type { AppInsight } from "./engine";
import { deliveredBy, diagnoseFunnel, funnelThrough, funnelWeeks, pendingFunnel, type NextCheck } from "./funnel";

const channels = [
  ["App referrer", "App referrals"], ["App Store search", "Search"],
  ["App Store browse", "Browse"], ["Web referrer", "Web referrals"],
  ["Institutional purchase", "Institutional"], ["Unavailable", "Unavailable"],
];
const format = (count: number) => count.toLocaleString("en-US");

// Each store chart counts events. A page view from a referral can arrive
// without a search impression, and a download can bypass the product page.
function sourceEvidence(rows: AnalyticsDay[], snapshotDay: string, saved: AppInsight["funnel"]) {
  const through = funnelThrough(snapshotDay);
  if (!saved.rates || !saved.comparison || saved.comparison.through !== through || saved.leak === "none") return;
  const start = addDays(through, -13);
  const days = rows.filter(r => r.day >= start && r.day <= through)
    .sort((a, b) => a.day.localeCompare(b.day));
  const { funnelToday: now, funnelBaseline: prior } = funnelWeeks(days, snapshotDay);
  if (!now || !prior || days.some(row =>
    !deliveredBy(row.day, row.downloadsProcessed, snapshotDay) ||
    !deliveredBy(row.day, row.discoveryProcessed, snapshotDay))) return;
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
  if (saved.leak === "search_visibility") {
    const expected = saved.comparison.search;
    if (!expected || now.search?.impressions !== expected.current.impressions ||
        now.search?.downloads !== expected.current.downloads || prior.search?.impressions !== expected.prior.impressions ||
        prior.search?.downloads !== expected.prior.downloads) return;
  }
  const text = [
    `Views ${format(prior.pageViews)} → ${format(now.pageViews)}. Impressions ${format(prior.impressions)} → ${format(now.impressions)}.`,
  ];
  const initial = days.slice(0, 7), current = days.slice(7);
  const dated = (week: AnalyticsDay[]) => week.filter(r => r.downloads > 0 ||
    (isCalendarDay(r.downloadsProcessed) && r.downloadsProcessed >= r.day && r.downloadsProcessed <= snapshotDay)).length;
  const before = dated(initial), after = dated(current);
  const missing = before < 7 || after < 7;
  if (missing) {
    text.push(`Downloads coverage is incomplete (${before} of 7 → ${after} of 7 days). Missing dates could change these counts.`);
  }
  const first = sourceTotals(initial), last = sourceTotals(current);
  const shifts = before && after && first && last ? channels.map(([name, label]) => {
    const start = first.get(name) ?? 0, end = last.get(name) ?? 0;
    return { label, start, end, loss: start - end };
  }).filter(r => r.loss).sort((a, b) => b.loss - a.loss) : [];
  if (shifts.length) text.push("Observed first downloads by source · " + shifts.map(
    r => `${r.label} ${format(r.start)} → ${format(r.end)}`,
  ).join(" · ") + ".");
  const total = (values: number[]) => values.reduce((n, v) => n + v, 0);
  const pair = (values: number[]) => [total(values.slice(0, 7)), total(values.slice(7))];
  const traffic = days.map(reconciledTraffic);
  let lostReach = false;
  if (traffic.every(t => t !== undefined)) {
    const [a, b] = pair(traffic.map(t => t["App Store search"]?.impressions ?? 0));
    if (a !== b && saved.leak !== "search_visibility")
      text.push(`Search impressions ${format(a)} → ${format(b)}.`);
    lostReach = 4 * (b + 1) <= 3 * a;
    if (prior.pageViews > now.pageViews) {
      const dropped = channels.map(([name, label]) => {
        const [from, to] = pair(traffic.map(t => t[name]?.pageViews ?? 0));
        return { label, from, to };
      }).sort((a, b) => (b.from - b.to) - (a.from - a.to))[0];
      if (dropped.from > dropped.to) text.push(`${dropped.label} page views ${format(dropped.from)} → ${format(dropped.to)}.`);
    }
  }
  const pages = days.map(reconciledSearchPages);
  const lead = shifts[0]?.loss > 0 ? shifts[0].label : "";
  let listLoss = false;
  if (!missing && shifts.some(s => s.label === "Search") && pages.every(p => p !== undefined)) {
    const [a, b] = pair(pages.map(p => p.list));
    const [c, d] = pair(pages.map(p => p.product));
    const [e, f] = pair(pages.map(p => p.other));
    listLoss = a - b > Math.max(0, c - d, e - f);
    text.push(`Search first downloads · Results list ${a} → ${b} · Product page ${c} → ${d}` +
      (e || f ? ` · Other ${e} → ${f}.` : "."));
  }

  let nextCheck: NextCheck | undefined;
  if (missing)
    nextCheck = { destination: lostReach || lead === "Search" ? "markets" : "app", recommendation: lostReach
      ? "Check report coverage, then compare Search impressions by storefront. Downloads are incomplete."
      : "Check report coverage before changing the listing. Compare the available traffic by source." };
  else if (lostReach && (lead === "Search" || saved.leak === "search_visibility"))
    nextCheck = { destination: "markets", recommendation: "Compare Search impressions by storefront. Check local keyword ranks where visibility fell most." };
  else if (lead === "Search")
    nextCheck = { destination: "markets", checkPageTest: true, recommendation: listLoss
      ? "Check the current Apple test before changing the first screenshot. Compare downloads from the results list separately."
      : "Check the current Apple test, then compare the first screenshot with the search terms in each storefront." };
  else if (lead === "Web referrals" || lead === "App referrals")
    nextCheck = { destination: "referrals", recommendation: "Check the last available referral week and look for changes in the referring apps or sites." };
  else if (lead === "Browse")
    nextCheck = { destination: "app", recommendation: "Review Browse traffic and featured placements before changing keywords." };
  return { text: text.join(" "), nextCheck };
}

export function sourceNote(rows: AnalyticsDay[], snapshotDay: string, saved: AppInsight["funnel"]) {
  return sourceEvidence(rows, snapshotDay, saved)?.text;
}

function dailySources(rows: AnalyticsDay[], alert: NonNullable<AppInsight["anomaly"]>, snapshotDay: string) {
  const match = rows.filter(r => r.day === alert.day);
  if (alert.metric !== "downloads" || match.length !== 1 || match[0].downloads !== alert.value) return;
  if (!deliveredBy(match[0].day, match[0].downloadsProcessed, snapshotDay)) return;
  const sources = sourceTotals(match);
  if (!sources || alert.value === 0) return;
  const parts = channels.flatMap(([name, label]) => {
    const n = sources.get(name);
    return n ? [`${label} ${format(n)}`] : [];
  });
  return parts.length ? "First downloads by source · " + parts.join(" · ") + "." : undefined;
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
  const funnel = insight.funnel.comparison && insight.funnel.leak !== "none";
  if (!funnel && !insight.anomaly) return;
  const analytics = await rows<AnalyticsDay>(analyticsPath).catch(() => []);
  if (insight.anomaly) insight.dailySources = dailySources(analytics, insight.anomaly, day);
  if (funnel) {
    const note = sourceEvidence(analytics, day, insight.funnel);
    if (note) insight.funnel = { ...insight.funnel, message: insight.funnel.message + " " + note.text, nextCheck: note.nextCheck };
    else if (insight.funnel.leak === "search_visibility" && analytics.length) {
      // Only a verified Search breakdown justifies a visibility alert.
      insight.funnel = pendingFunnel();
    }
  }
}
