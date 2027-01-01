import { isCalendarDay } from "@/lib/countFrom";
import { addDays, rowsInMonth } from "@/lib/dates";
import { reconciledSearchPages, reportedSearchDownloads, reportedSearchMarkets, reportedTraffic, sourceTotals } from "@/lib/sources/analytics";
import { analyticsPath, ratingsPath, type AnalyticsDay, type RatingPoint } from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";
import { detectAnomalies, releaseContext } from "./anomaly";
import { priorWeekdays, reportMonths } from "./baseline";
import type { AppInsight } from "./engine";
import { compareSearchMarkets } from "./search-markets";
import { deliveredBy, diagnoseFunnel, funnelThrough, funnelWeeks, hasDiscoveryCoverage, pendingFunnel, reportedDownloads, weeklyCoverage, type NextCheck } from "./funnel";

const channels = [
  ["App referrer", "App referrals"], ["App Store search", "Search"],
  ["App Store browse", "Browse"], ["Web referrer", "Web referrals"],
  ["Institutional purchase", "Institutional"], ["Unavailable", "Unavailable"],
];
const format = (count: number) => count.toLocaleString("en-US");

// Each store chart counts events. A page view from a referral can arrive
// without a search impression, and a download can bypass the product page.
function sourceEvidence(rows: AnalyticsDay[], snapshotDay: string, snapshot: AppInsight["funnel"], refresh = false) {
  const through = funnelThrough(snapshotDay);
  if (!snapshot.rates || snapshot.comparison?.through !== through || snapshot.leak === "none") return;
  const start = addDays(through, -13);
  const days = rows.filter(r => r.day >= start && r.day <= through)
    .sort((a, b) => a.day.localeCompare(b.day));
  const { funnelToday: now, funnelBaseline: prior, weekdayPairs } = funnelWeeks(days, snapshotDay);
  if (!now || !prior || days.some(row =>
    !deliveredBy(row.day, row.downloadsProcessed, snapshotDay) ||
    !deliveredBy(row.day, row.discoveryProcessed, snapshotDay))) return;
  const check = diagnoseFunnel(now, prior, through);
  // Only a complete, explicitly dated revision can replace the whole alert.
  // Source notes alone must still match their caller's saved totals.
  const revised = refresh && (snapshot.leak === "pageView_to_install" || snapshot.leak === "impression_to_pageView") &&
    weekdayPairs?.length === 7 && days.every(r => r.downloadsProcessed && r.discoveryProcessed &&
      [r.pageViews, r.impressions].every(n => Number.isSafeInteger(n) && n >= 0)) &&
    [now, prior].every(w => [w.downloads, w.pageViews, w.impressions].every(Number.isSafeInteger));
  const saved = revised ? check : snapshot;
  if (!saved.comparison) return;
  const trafficCounts = saved.comparison.traffic;
  if (trafficCounts) {
    if (trafficCounts.views !== now.pageViews || trafficCounts.impressions !== now.impressions ||
        trafficCounts.priorViews !== prior.pageViews || trafficCounts.priorImpressions !== prior.impressions) return;
  } else if (!now.pageViews || !prior.pageViews || !now.downloads || !prior.downloads) {
    // Older snapshots stored only rates. A zero numerator loses the denominator.
    return;
  }
  if (now.downloads !== saved.comparison.downloads || prior.downloads !== saved.comparison.baselineDownloads) return;
  const searchMarkets = compareSearchMarkets(days, snapshotDay, weekdayPairs);
  // Pre-coverage snapshots may have counted undated zeros as actual losses.
  if (saved.leak === "none" || (!saved.comparison.coverage && weeklyCoverage(check) === "partial")) {
    return { diagnosis: check, weekdayPairs, searchMarkets, text: "", nextCheck: undefined };
  }
  if (check.leak !== saved.leak || (Object.keys(check.rates) as (keyof typeof check.rates)[]).some(k => check.rates[k] !== saved.rates[k])) return;
  if (saved.leak === "search_visibility" || saved.leak === "search_downloads") {
    const expected = saved.comparison.search;
    if (!expected || now.search?.impressions !== expected.current.impressions ||
        now.search?.downloads !== expected.current.downloads || prior.search?.impressions !== expected.prior.impressions ||
        prior.search?.downloads !== expected.prior.downloads) return;
  }
  const text = [
    `Views ${format(prior.pageViews)} → ${format(now.pageViews)} across all pages. Impressions ${format(prior.impressions)} → ${format(now.impressions)}.`,
  ];
  const initial = days.slice(0, 7), current = days.slice(7);
  const first = sourceTotals(initial), last = sourceTotals(current);
  const shifts = first && last ? channels.map(([name, label]) => {
    const start = first.get(name) ?? 0, end = last.get(name) ?? 0;
    return { name, label, start, end, loss: start - end };
  }).filter(r => r.loss).sort((a, b) => b.loss - a.loss) : [];
  if (shifts.length) text.push("Observed first downloads by source · " + shifts.map(
    r => `${r.label} ${format(r.start)} → ${format(r.end)}`,
  ).join(" · ") + ".");
  const total = (values: number[]) => values.reduce((n, v) => n + v, 0);
  const pair = (values: number[]) => [total(values.slice(0, 7)), total(values.slice(7))];
  // Removing the largest paired loss leaves the smallest decline among all
  // six-day comparisons. Only the overall alert has a two-download floor.
  function onePairLoss(label: string, values: number[], margin = 0) {
    const [from, to] = pair(values);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from <= to + margin) return;
    const losses = initial.map((_, i) => values[i] - values[i + 7]);
    const i = losses.indexOf(Math.max(...losses));
    const before = from - values[i], after = to - values[i + 7];
    if (before <= after + margin)
      return `${label} on ${initial[i].day} and ${current[i].day} · ${format(values[i])} → ${format(values[i + 7])} · other six weekdays ${format(before)} → ${format(after)}.`;
  }
  const traffic = days.map(reportedTraffic);
  let lostReach = false;
  let reachNote: string | undefined;
  if (traffic.every(t => t !== undefined)) {
    const impressions = traffic.map(t => t["App Store search"]?.impressions ?? 0);
    const [a, b] = pair(impressions);
    if (a !== b && saved.leak !== "search_visibility")
      text.push(`Search impressions ${format(a)} → ${format(b)}.`);
    lostReach = 4 * (b + 1) <= 3 * a;
    if (lostReach && days.every(r => r.discoveryProcessed))
      reachNote = onePairLoss("Search impressions", impressions);
    // Search first downloads include installs from results without a page view.
    // Use this event ratio only with complete Search splits for both weeks.
    if (prior.search && now.search && a > 0 && b > 0 &&
        (a !== b || prior.search.downloads !== now.search.downloads) &&
        days.every(r => r.discoveryReported || r.discoveryProcessed)) {
      text.push("Search first downloads per 1,000 Search impressions " +
        `${(1_000 * prior.search.downloads / a).toFixed(1)} → ${(1_000 * now.search.downloads / b).toFixed(1)}.`);
    }
    if (prior.pageViews > now.pageViews) {
      const dropped = channels.map(([name, label]) => {
        const [from, to] = pair(traffic.map(t => t[name]?.pageViews ?? 0));
        return { label, from, to };
      });
      const biggest = Math.max(...dropped.map(row => row.from - row.to));
      for (const { label, from, to } of dropped) {
        if (biggest > 0 && from - to === biggest) text.push(`${label} page views ${format(from)} → ${format(to)}.`);
      }
    }
  }
  const pages = days.map(reconciledSearchPages);
  const leaders = shifts.filter(s => s.loss > 0 && s.loss === shifts[0].loss);
  const lead = leaders.length === 1 ? leaders[0].label : undefined;
  const searchChanged = shifts.some(s => s.label === "Search");
  let listLoss = false;
  let pageNote: string | undefined;
  // First downloads can move between surfaces while the Search total stays flat.
  let pageShift = false;
  if (days.every(row => row.downloadsProcessed) && pages.every(p => p !== undefined)) {
    const [a, b] = pair(pages.map(p => p.list));
    const [c, d] = pair(pages.map(p => p.product));
    const [e, f] = pair(pages.map(p => p.other));
    pageShift = a !== b || c !== d || e !== f;
    listLoss = a - b > Math.max(0, c - d, e - f);
    if (listLoss)
      pageNote = onePairLoss("Search results list first downloads", pages.map(p => p.list));
    else if (c - d > Math.max(0, a - b, e - f))
      pageNote = onePairLoss("Search product page first downloads", pages.map(p => p.product));
    else if (e - f > Math.max(0, a - b, c - d))
      pageNote = onePairLoss("Search first downloads from other pages", pages.map(p => p.other));
    if (pageShift) text.push(`Search first downloads · Results list ${format(a)} → ${format(b)} · Product page ${format(c)} → ${format(d)}` +
      (e || f ? ` · Other ${format(e)} → ${format(f)}.` : "."));
  } else if (searchChanged) {
    text.push("Search page breakdown unavailable.");
  }

  // Discovery counts only product views here. Its coverage is independent of
  // whether Apple supplied a country split for first downloads.
  if (searchMarkets) {
    const views = (i: 0 | 1) => total(searchMarkets.rows.map(row => row.views[i]));
    const before = views(0), after = views(1);
    if (before !== after || pageShift || searchChanged)
      text.push(`Search product page views ${format(before)} → ${format(after)}.`);
  }

  let nextCheck: NextCheck | undefined;
  if (saved.leak === "search_downloads") {
    nextCheck = { destination: "markets", metric: "downloads",
      recommendation: "Compare Search first downloads by storefront. Check results list and product page counts separately." };
  } else if (leaders.length > 1) {
    const sources = new Intl.ListFormat("en-US").format(leaders.map(s => s.label));
    const loss = leaders[0].loss;
    nextCheck = { destination: "app",
      recommendation: `Compare ${sources} separately. They had ${format(loss)} fewer first ${loss === 1 ? "download" : "downloads"} each.` };
  } else if (lostReach && (lead === "Search" || saved.leak === "search_visibility"))
    nextCheck = { destination: "markets", metric: "impressions", recommendation: "Compare Search impressions by storefront. Check local keyword ranks where visibility fell most." };
  else if (lead === "Search")
    nextCheck = { destination: "markets", recommendation: listLoss
      ? "Test one opening screenshot for the results list. Track first downloads that bypass the product page."
      : "Compare Search by storefront, then check whether the first screenshot answers the search query." };
  else if (lead === "Web referrals" || lead === "App referrals")
    nextCheck = { destination: "referrals", recommendation: "Check the last available referral week and look for changes in the referring apps or sites." };
  else if (lead === "Browse")
    nextCheck = { destination: "app", recommendation: "Review Browse traffic and featured placements before changing keywords." };
  // The weekly alert can survive even if the source or page behind the
  // recommendation no longer shows a loss. Check the overall decline first.
  if (saved.leak !== "search_downloads" && weekdayPairs?.length === 7 &&
      prior.downloads > now.downloads + 1 && days.every(r => r.downloadsProcessed)) {
    const overall = onePairLoss("First downloads", days.map(r => r.downloads), 1);
    let note = overall;
    if (!note && nextCheck && leaders.length === 1) {
      const visibility = nextCheck.metric === "impressions";
      const source = visibility ? shifts.find(s => s.label === "Search") : leaders[0];
      if (source) {
        const label = nextCheck.destination === "referrals"
          ? `First downloads from ${source.label.toLowerCase()}` : `${source.label} first downloads`;
        note = onePairLoss(label, days.map(r => r.bySource[source.name] ?? 0));
      }
      if (!note && source?.label === "Search") note = visibility ? reachNote : pageNote;
    }
    if (note) {
      text.push(note);
      nextCheck = { destination: nextCheck?.destination ?? "app", metric: nextCheck?.metric,
        recommendation: overall
          ? "Check those two dates before changing the listing. The other six weekdays alone would not trigger this alert."
          : "Check those two dates before changing the listing. The other six weekdays combined show no decline in this measure." };
    }
  }
  return { diagnosis: check, weekdayPairs, searchMarkets, text: text.join(" "), nextCheck };
}

export function sourceNote(rows: AnalyticsDay[], snapshotDay: string, saved: AppInsight["funnel"]) {
  return sourceEvidence(rows, snapshotDay, saved)?.text;
}

function leadingMarket(row: AnalyticsDay) {
  if (!row.discoveryProcessed) return;
  const markets = reportedSearchMarkets(row);
  if (!markets) return;
  const ordered = Object.entries(markets).sort((a, b) => b[1].impressions - a[1].impressions);
  if (!ordered.length || !ordered[0][1].impressions || ordered[0][1].impressions === ordered[1]?.[1].impressions) return;
  const [country, { impressions, productViews }] = ordered[0];
  const total = ordered.reduce((sum, [, m]) => sum + m.impressions, 0);
  const downloads = row.downloadsProcessed ? reportedSearchDownloads(row) : undefined;
  const firsts = downloads?.[country] ?? 0;
  return `${country} led Search with ${format(impressions)} of ${format(total)} impressions · ` +
    `${format(productViews)} product page ${productViews === 1 ? "view" : "views"}` +
    (downloads ? ` · ${format(firsts)} first ${firsts === 1 ? "download" : "downloads"}.` : ".");
}

// A revision can leave the mean unchanged. Verify the original weekday
// cohort and score before applying a correction or testing one more event.
function verifiedReplay(prior: AnalyticsDay[], alert: NonNullable<AppInsight["anomaly"]>) {
  const { appId, metric, day, value, direction } = alert;
  const series = prior.map(r => ({ day: r.day, value: r.downloads }));
  const replay = (count: number) => detectAnomalies({
    appId, metric, day, releases: alert.release ? [alert.release] : [], series: [...series, { day, value: count }],
  });
  const result = replay(value);
  if (!result || result.baseline !== alert.baseline || result.weekdayCount !== alert.weekdayCount ||
      !Number.isFinite(alert.z) || result.direction !== direction || Math.abs(result.z - alert.z) > 1e-9) return;
  return replay;
}

function oneDownloadNote(prior: AnalyticsDay[], alert: NonNullable<AppInsight["anomaly"]>) {
  const replay = verifiedReplay(prior, alert);
  if (!replay) return;
  const drop = alert.direction === "drop";
  const { value } = alert;
  const adjusted = value + (drop ? 1 : -1);
  if (adjusted >= 0 && Number.isSafeInteger(adjusted) && !replay(adjusted))
    return `One ${drop ? "more" : "fewer"} first download would have cleared this alert.`;
}

function dailyEvidence(rows: AnalyticsDay[], alert: NonNullable<AppInsight["anomaly"]>, snapshotDay: string,
  complete: boolean, canReprioritize: boolean) {
  const match = rows.filter(r => r.day === alert.day);
  if (alert.metric !== "downloads" || match.length !== 1 || match[0].downloads !== alert.value) return;
  const row = match[0];
  if (!reportedDownloads(row, snapshotDay)) return;
  const text: string[] = [];
  // A later batch can backfill a weekday without changing the alert day.
  // Verify counts independently of the optional source and Discovery files.
  const cohort = priorWeekdays(rows, alert.day);
  const prior = cohort.filter(r => reportedDownloads(r, snapshotDay));
  const total = prior.reduce((sum, r) => sum + r.downloads, 0);
  const matches = complete && prior.length >= 3 && prior.length === alert.weekdayCount &&
    new Set(cohort.map(r => r.day)).size === cohort.length &&
    Number.isSafeInteger(total) && total / prior.length === alert.baseline;
  // The parser marks a Discovery-only placeholder pending without a date.
  // Never count that zero. A dated dispute or late delivery prevents a downgrade.
  const settled = cohort.every(r => reportedDownloads(r, snapshotDay) ||
    (r.downloads === 0 && r.downloadsProcessed === undefined && Object.values(r.bySource ?? {}).every(n => n === 0)));
  const note = matches && settled && oneDownloadNote(prior, alert);
  if (note) text.push(note);
  // A stream averaging at most two first downloads can cross the alert
  // threshold on a single count. Keep the signal, below weekly losses.
  const watchOnly = canReprioritize && !!note && alert.direction === "drop" && alert.baseline <= 2 &&
    !!row.downloadsProcessed && prior.every(r => !!r.downloadsProcessed || (r.downloads > 0 && !!sourceTotals([r])));
  const excluded = cohort.length - prior.length;
  if (watchOnly && excluded) {
    text.push(`${excluded} earlier ${excluded === 1 ? "weekday" : "weekdays"} excluded because no download count was verified.`);
  }
  const sources = sourceTotals(match);
  if (sources) {
    const previous = matches ? sourceTotals(prior) : undefined;
    const parts = channels.flatMap(([name, label]) => {
      const current = sources.get(name) ?? 0, before = previous?.get(name) ?? 0;
      if (!current && !before) return [];
      const prefix = previous ? (before / prior.length).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " → " : "";
      return [`${label} ${prefix}${format(current)}`];
    });
    if (parts.length) text.push((previous ? "Weekday average → alert day" : "First downloads by source") +
      " · " + parts.join(" · ") + ".");
    const pages = reconciledSearchPages(row);
    if (pages && (sources.get("App Store search") ?? 0) > 0) {
      text.push(`Search first downloads · Results list ${format(pages.list)} · Product page ${format(pages.product)}` +
        (pages.other ? ` · Other ${format(pages.other)}.` : "."));
    }
  }
  if (hasDiscoveryCoverage(row) && deliveredBy(row.day, row.discoveryProcessed, snapshotDay) &&
      [row.impressions, row.pageViews].every(n => Number.isSafeInteger(n) && n >= 0)) {
    text.push(`${format(row.impressions)} ${row.impressions === 1 ? "impression" : "impressions"} · ` +
      `${format(row.pageViews)} ${row.pageViews === 1 ? "page view" : "page views"} across all pages.`);
    const market = leadingMarket(row);
    if (market) text.push(market);
  } else {
    text.push("Discovery data pending or unavailable.");
  }
  return { detail: text.join(" "), watchOnly };
}

type Reader = Pick<Store, "readJson">;

// Only enrich flagged apps. Dashboard reads use a single repository snapshot.
// Missing evidence should never prevent the rest of the dashboard from loading.
export async function addAlertContext(store: Reader, id: string, day: string, insight: AppInsight) {
  if (!isCalendarDay(day) || !/^\d+$/.test(id)) return;
  const months = [...new Set([day.slice(0, 7), addDays(day, -16).slice(0, 7)])]
    .filter(m => !insight.countFrom || m >= insight.countFrom.slice(0, 7));
  async function rows<T extends { day: string }>(path: (appId: string, day: string) => string, month: string) {
    const file = await store.readJson<T[]>(path(id, month + "-01"), []);
    return rowsInMonth(file, month).filter(r => isCalendarDay(r?.day) && r.day <= day &&
      (!insight.countFrom || r.day >= insight.countFrom));
  }
  if (insight.anomaly?.cause) {
    const ratings = (await Promise.all(months.map(m => rows<RatingPoint>(ratingsPath, m).catch(() => [])))).flat();
    const releases = ratings.flatMap(r =>
      r.release && isCalendarDay(r.release.date) && r.release.date <= r.day
        ? [r.release] : []);
    if (insight.anomaly.release) releases.push(insight.anomaly.release);
    insight.anomaly = { ...insight.anomaly, ...releaseContext(insight.anomaly.day, releases, insight.countFrom) };
  }
  const funnel = insight.funnel.comparison && insight.funnel.leak !== "none";
  if (!funnel && !insight.anomaly) return;
  // The alert's weekday cohort follows its report day. The weekly funnel
  // continues to follow the snapshot day and can need a different month.
  const alertDay = insight.anomaly?.day;
  const history = isCalendarDay(alertDay) && alertDay <= day ? reportMonths(alertDay, insight.countFrom) : [];
  const needed = [...new Set([...history, ...(funnel ? months : [])])];
  const files = new Map(await Promise.all(needed.map(async m =>
    [m, await rows<AnalyticsDay>(analyticsPath, m).catch(() => undefined)] as const)));
  if (insight.anomaly) {
    const rows = history.flatMap(m => files.get(m) ?? []);
    const complete = history.every(m => files.get(m));
    const alert = insight.anomaly;
    const match = rows.filter(r => r.day === alert.day);
    if (complete && alert.metric === "downloads" && match.length === 1 && match[0].downloads !== alert.value &&
        match[0].downloadsProcessed && reportedDownloads(match[0], day)) {
      const cohort = priorWeekdays(rows, alert.day);
      const prior = cohort.filter(r => reportedDownloads(r, day));
      if (new Set(cohort.map(r => r.day)).size === cohort.length && prior.every(r => r.downloadsProcessed)) {
        const replay = verifiedReplay(prior, alert);
        if (replay) insight.anomaly = replay(match[0].downloads);
      }
    }
    if (insight.anomaly) {
      const confirmed = insight.anomaly.appId === id && history.every(m => files.get(m)?.length);
      const evidence = dailyEvidence(rows, insight.anomaly, day, complete, confirmed);
      insight.dailySources = evidence?.detail;
      if (evidence?.watchOnly) insight.anomaly = { ...insight.anomaly, watchOnly: true };
    }
  }
  if (funnel) {
    const analytics = months.flatMap(m => files.get(m) ?? []);
    const note = sourceEvidence(analytics, day, insight.funnel, true);
    if (note) {
      // Apple may revise a source without changing the total. Show the same
      // validated delivery in the weekly alert and the shared weekday table.
      insight.weekdayPairs = note.weekdayPairs;
      insight.searchMarkets = note.searchMarkets;
      insight.funnel = {
        ...note.diagnosis,
        message: [note.diagnosis.message, note.text].filter(Boolean).join(" "),
        nextCheck: note.nextCheck,
      };
    } else if ((insight.funnel.leak === "search_visibility" || insight.funnel.leak === "search_downloads") && analytics.length) {
      // A stale Search signal does not invalidate the snapshot's first downloads.
      // Accept revised sources only if all seven dated counts still agree.
      const saved = insight.funnel.comparison;
      if (saved?.coverage) {
        // A revised source split can invalidate this alert even when the totals agree.
        const { through, coverage, downloads, baselineDownloads } = saved;
        insight.downloadWindow = { through, coverage, downloads, baselineDownloads };
        const { weekdayPairs } = funnelWeeks(analytics, day);
        const previous = insight.weekdayPairs;
        if (weekdayPairs?.length === 7 && previous?.length === 7 &&
            weekdayPairs.every(({ day, prior, current }, i) => {
              const old = previous[i];
              return old?.day === day && old.prior === prior && old.current === current;
            })) insight.weekdayPairs = weekdayPairs;
      }
      insight.funnel = pendingFunnel();
      insight.searchMarkets = undefined;
    }
  }
}
