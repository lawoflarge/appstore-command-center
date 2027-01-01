import type { SearchMarkets } from "@/lib/intelligence/search-markets";
import type { PositionReport } from "./release-positions";
import { recheckSummary } from "./position-summary";

export type RecentSearch = Pick<SearchMarkets, "through" | "downloadsComplete" | "rows"> & { dates: string[] };
type Rows = PositionReport["rows"];
type Pair = [number, number];
const zero = (): Pair => [0, 0];
const change = (pair?: Pair) => pair ? pair[1] - pair[0] : 0;

// Filter by the queries, then join once per market. Apple's counts cover
// every Search phrase for this app in that country, even in exact mode.
export function marketEvidence(search: RecentSearch, matching: Rows) {
  const groups = new Map<string, Rows>();
  for (const row of matching) {
    const group = groups.get(row.country) ?? [];
    group.push(row);
    groups.set(row.country, group);
  }
  const metrics = new Map(search.rows.map(row => [row.country, row]));
  const rows = [...groups].map(([country, positions]) => {
    const counts = recheckSummary(positions);
    // The upstream aggregate is sparse only after it has reconciled.
    const totals: RecentSearch["rows"][number] = metrics.get(country) ?? {
      country, impressions: zero(), views: zero(), downloads: search.downloadsComplete ? zero() : undefined,
    };
    return {
      ...totals, queries: positions.length, compared: counts.compared,
      stayedOut: counts.stayedOut, stayedIn: counts.stayedIn, reversed: counts.backIn + counts.backOut,
    };
  });
  rows.sort((a, b) => change(a.downloads) - change(b.downloads) ||
    change(a.impressions) - change(b.impressions) || a.country.localeCompare(b.country));
  return { ...search, rows };
}
