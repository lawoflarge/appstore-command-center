import { isCalendarDay } from "@/lib/countFrom";
import { addDays, dayRange } from "@/lib/dates";
import { reportedSearchDownloadPagesByCountry, reportedSearchDownloads, reportedSearchMarkets } from "@/lib/sources/analytics";
import type { AnalyticsDay } from "@/lib/store/paths";
import { funnelThrough, reportedDiscovery, reportedDownloads } from "./funnel";

export interface SearchMarkets {
  through: string;
  downloadsComplete: boolean;
  rows: {
    country: string;
    impressions: [number, number];
    views: [number, number];
    downloads?: [number, number];
    pages?: { list: [number, number]; product: [number, number]; other: [number, number] };
  }[];
}

// Every pair is prior week, then current week. A sparse map is safe to
// interpret as zero for an absent country only after the day reconciles.
function pair(values: number[]): [number, number] {
  const sum = (week: number[]) => week.reduce((n, value) => n + value, 0);
  return [sum(values.slice(0, 7)), sum(values.slice(7))];
}

export function compareSearchMarkets(rows: AnalyticsDay[], snapshot: string): SearchMarkets | undefined {
  if (!isCalendarDay(snapshot)) return;
  const through = funnelThrough(snapshot);
  const dates = dayRange(addDays(through, -13), through);
  const days = rows.filter(r => r.day >= dates[0] && r.day <= through)
    .sort((a, b) => a.day.localeCompare(b.day));
  if (days.length !== 14 || days.some((r, i) => r.day !== dates[i])) return;

  const discovery = days.map(r => r.discoveryProcessed && reportedDiscovery(r, snapshot)
    ? reportedSearchMarkets(r) : undefined);
  if (!discovery.every(d => d !== undefined)) return;
  const downloads = days.map(r => r.downloadsProcessed && reportedDownloads(r, snapshot)
    ? reportedSearchDownloads(r) : undefined);
  const firsts = downloads.every(d => d !== undefined) ? downloads : [];
  const countries = new Set([...discovery, ...firsts].flatMap(d => Object.keys(d)));
  const markets = [...countries].sort().map(country => ({
    country,
    impressions: pair(discovery.map(d => d[country]?.impressions ?? 0)),
    views: pair(discovery.map(d => d[country]?.productViews ?? 0)),
    downloads: pair(firsts.map(d => d[country] ?? 0)),
  }));
  // Counts are nonnegative, so safe weekly totals bound every country too.
  const safe = (key: "impressions" | "views" | "downloads") =>
    [0, 1].every(i => Number.isSafeInteger(markets.reduce((n, r) => n + r[key][i], 0)));
  if (!safe("impressions") || !safe("views")) return;
  const downloadsComplete = firsts.length === 14 && safe("downloads");
  const splits = downloadsComplete ? days.map(reportedSearchDownloadPagesByCountry) : [];
  const pages = splits.length === 14 && splits.every(d => d !== undefined) ? splits : undefined;
  return {
    through, downloadsComplete,
    rows: markets.filter(r => r.impressions.some(Boolean) || r.views.some(Boolean) ||
      (downloadsComplete && r.downloads.some(Boolean)))
      .map(({ downloads, ...traffic }) => {
        if (!downloadsComplete) return traffic;
        if (!pages) return { ...traffic, downloads };
        const counts = pages.map(d => d[traffic.country]);
        return { ...traffic, downloads, pages: {
          list: pair(counts.map(d => d?.list ?? 0)),
          product: pair(counts.map(d => d?.product ?? 0)),
          other: pair(counts.map(d => d?.other ?? 0)),
        } };
      }),
  };
}
