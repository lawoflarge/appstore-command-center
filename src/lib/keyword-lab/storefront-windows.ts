import { addDays, berlinDay, dayRange, monthsBetween, rowsInMonth, ymd } from "@/lib/dates";
import { reportedDiscovery, reportedDownloads } from "@/lib/intelligence/funnel";
import { reportedSearchDownloadPagesByCountry, reportedSearchDownloads, reportedSearchMarkets } from "@/lib/sources/analytics";
import { analyticsPath, type AnalyticsDay } from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";
import { uniqueDays } from "./outcomes";

function daily(row: AnalyticsDay | undefined, country: string, snapshot: string) {
  if (!row) return;
  const traffic = row.discoveryProcessed && reportedDiscovery(row, snapshot) ? reportedSearchMarkets(row) : undefined;
  const downloads = row.downloadsProcessed && reportedDownloads(row, snapshot) ? reportedSearchDownloads(row) : undefined;
  const pages = downloads && reportedSearchDownloadPagesByCountry(row);
  return {
    impressions: traffic ? traffic[country]?.impressions ?? 0 : undefined,
    views: traffic ? traffic[country]?.productViews ?? 0 : undefined,
    downloads: downloads ? downloads[country] ?? 0 : undefined,
    list: pages ? pages[country]?.list ?? 0 : undefined,
    product: pages ? pages[country]?.product ?? 0 : undefined,
    other: pages ? pages[country]?.other ?? 0 : undefined,
  };
}

type Day = ReturnType<typeof daily>;
function compare(days: Day[], field: keyof NonNullable<Day>) {
  const values = days.flatMap(d => d?.[field] ?? []);
  if (values.length !== 14) return null;
  const prior = values.slice(0, 7);
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
  const counts = [sum(prior), sum(values.slice(7))];
  if (!counts.every(Number.isSafeInteger)) return null;
  const change = counts[1] - counts[0];
  const shifts = prior.map((n, i) => change - (values[i + 7] - n));
  return {
    counts, change, withoutPair: [Math.min(...shifts), Math.max(...shifts)],
    held: change !== 0 && shifts.every(delta => Math.sign(delta) === Math.sign(change)),
  };
}

// A stored portfolio comparison can predate the latest Apple corrections.
// Rebuild each rolling week from canonical dates without pooling windows.
export async function storefrontWindows(db: Store, appId: string, country: string, through: string, cutoff: string) {
  const now = new Date();
  const today = ymd(now);
  if (through >= today || through < addDays(today, -90) || through < cutoff) throw Error("Unavailable comparison date");
  const end = addDays(through, 2) < today ? addDays(through, 2) : addDays(today, -1);
  const start = addDays(through, -15);
  const months = monthsBetween((cutoff > start ? cutoff : start).slice(0, 7), end.slice(0, 7));
  const rows = (await Promise.all(months.map(async m =>
    rowsInMonth(await db.readJson<AnalyticsDay[]>(analyticsPath(appId, m), []), m)))).flat();
  const reports = uniqueDays(rows, cutoff, today);
  const snapshot = berlinDay(now);
  const days = dayRange(start, end).map(date => daily(reports.get(date), country, snapshot));
  const windows = dayRange(addDays(through, -2), end).map((date, index) => {
    const period = days.slice(index, index + 14);
    const list = compare(period, "list"), product = compare(period, "product"), other = compare(period, "other");
    const downloads = compare(period, "downloads");
    return {
      through: date, impressions: compare(period, "impressions"), views: compare(period, "views"), downloads,
      pages: downloads && list && product && other ? { list: list.counts, product: product.counts, other: other.counts } : null,
    };
  });
  return { appId, country, through, windows };
}

export type StorefrontWindows = Awaited<ReturnType<typeof storefrontWindows>>;
