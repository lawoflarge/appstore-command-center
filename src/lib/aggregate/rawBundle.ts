import type { Store } from "@/lib/store/store";
import {
  salesPath, analyticsPath, ratingsPath, reviewsPath, keywordsPath, appMetaPath, redownloadHistoryPath,
  type RedownloadHistory,
  type SalesDay, type AnalyticsDay, type RatingPoint, type Review, type KeywordRank, type AppMeta,
} from "@/lib/store/paths";
import { monthsBetween, rowsInMonth } from "@/lib/dates";
import { firstReportMonth, loadCountFrom, onOrAfter, reviewsOnOrAfter } from "@/lib/countFrom";
import type { RawBundle } from "./series";

function lastNMonths(today: string, n: number): string[] {
  const out: string[] = [];
  const d = new Date(today.slice(0, 7) + "-01T00:00:00Z");
  for (let i = 0; i < n; i++) {
    out.push(d.toISOString().slice(0, 7) + "-01");
    d.setUTCMonth(d.getUTCMonth() - 1);
  }
  return out;
}

export async function loadRawBundle(
  store: Store, appIds: string[], today: string, months?: number,
): Promise<RawBundle> {
  const recent = lastNMonths(today, months ?? 4);
  const apps: RawBundle["apps"] = {};
  const sales: RawBundle["sales"] = {};
  const analytics: RawBundle["analytics"] = {};
  const ratings: RawBundle["ratings"] = {};
  const reviews: RawBundle["reviews"] = {};
  const keywords: RawBundle["keywords"] = {};
  const recovered: RedownloadHistory = {};
  const [cf, history] = await Promise.all([
    loadCountFrom(store),
    store.readJson<RedownloadHistory>(redownloadHistoryPath(), {}),
  ]);

  await Promise.all(appIds.map(async (id) => {
    const meta = await store.readJson<AppMeta | null>(appMetaPath(id), null);
    apps[id] = { name: meta?.name ?? id };
    const from = cf[id];
    // Apple's rolling reports can predate discovery. Keep recent months even for
    // new apps, and extend older apps to Glance's lifetime range for YTD and All.
    const first = firstReportMonth(meta?.firstSeen || today, from);
    const monthStarts = months === undefined && first < recent[recent.length - 1].slice(0, 7)
      ? monthsBetween(first, today.slice(0, 7)).reverse().map(m => m + "-01")
      : recent;
    const [s, a, r, k] = await Promise.all([
      Promise.all(monthStarts.map((m) => store.readJson<SalesDay[]>(salesPath(id, m), []))),
      Promise.all(monthStarts.map((m) => store.readJson<AnalyticsDay[]>(analyticsPath(id, m), []))),
      Promise.all(monthStarts.map((m) => store.readJson<RatingPoint[]>(ratingsPath(id, m), []))),
      Promise.all(monthStarts.map((m) => store.readJson<KeywordRank[]>(keywordsPath(id, m), []))),
    ]);
    // Filter each month file to its own month before flattening — Apple's rolling analytics window
    // can spill a prior month's days into the current file, which would double-count in funnel /
    // breakdown reads (they sum every row) and resolve to stale values in the day-keyed maps.
    // Then drop anything before the app's countFrom (app transfer, see lib/countFrom.ts): every
    // chart, funnel and breakdown on Glance and the per-app page reads through here.
    sales[id] = onOrAfter(s.flatMap((rows, i) => rowsInMonth(rows, monthStarts[i])), from)
      .map(({ day, total, byCountry, redownloads, redownloadsByCountry, proceedsUsd, proceedsEur, reportAvailable }) =>
        ({ day, total, byCountry, redownloads, redownloadsByCountry, proceedsUsd, proceedsEur, reportAvailable }));
    // Older sales reports omitted redownloads. Keep their recovery separate so a
    // missing sales day never becomes a report of zero revenue or zero first installs.
    if (history[id]) {
      const days = new Map(sales[id].map(row => [row.day, row]));
      const candidates = Object.entries(history[id]).map(([day, counts]) => ({ day, counts }));
      for (const { day, counts } of onOrAfter(candidates, from)) {
        if (!monthStarts.includes(day.slice(0, 8) + "01") || day > today) continue;
        const current = days.get(day);
        if (current?.redownloadsByCountry || current?.redownloads) continue;
        (recovered[id] ??= {})[day] = counts;
      }
    }
    // Keep the daily country maps in the shared snapshot for Insights. Charts can span 18 months.
    analytics[id] = onOrAfter(a.flatMap((rows, i) => rowsInMonth(rows, monthStarts[i])), from)
      .map(row => {
        const day = { ...row };
        delete day.searchDiscoveryByCountry;
        delete day.searchDownloadsByCountry;
        delete day.searchDownloadPagesByCountry;
        return day;
      });
    ratings[id] = onOrAfter(r.flatMap((rows, i) => rowsInMonth(rows, monthStarts[i])), from)
      .map(({ day, count, avg }) => ({ day, count, avg }));
    keywords[id]  = onOrAfter(k.flatMap((rows, i) => rowsInMonth(rows, monthStarts[i])), from)
      .map(({ day, term, country, rank }) => ({ day, term, country, rank }));
    reviews[id] = reviewsOnOrAfter(await store.readJson<Review[]>(reviewsPath(id), []), from)
      .filter((r) => !r.archived)
      .map(({ id, createdDate, responded }) => ({ id, createdDate, responded }));
  }));

  return { apps, sales, recovered, analytics, ratings, reviews, keywords, today };
}
