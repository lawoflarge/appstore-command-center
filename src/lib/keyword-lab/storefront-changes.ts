import type { StorefrontReport } from "./storefront-context";

export type SearchMeasure = "impressions" | "views" | "downloads";
type Counts = [number, number];
type RecordRow = StorefrontReport["groups"][number]["rows"][number] & {
  appId: string;
  counts: Counts;
  change: number;
};

function compare(row: RecordRow, group: RecordRow[]) {
  const peers = group.filter(r => r.appId !== row.appId);
  const totals: Counts = [0, 0];
  let rose = 0, fell = 0, highest = 0, lowest = 0;
  for (const p of peers) {
    totals[0] += p.counts[0];
    totals[1] += p.counts[1];
    if (p.change > 0) rose++;
    if (p.change < 0) fell++;
    highest = Math.max(highest, p.change);
    lowest = Math.min(lowest, p.change);
  }
  if (!totals.every(Number.isSafeInteger)) throw Error("Invalid storefront total");
  const change = totals[1] - totals[0];
  // Worst case for the direction of the combined change. If it holds
  // here it also holds after leaving out any other single application.
  const withoutLargest = peers.length < 2 || !change ? null : change - (change > 0 ? highest : lowest);
  const opposite = withoutLargest !== null && (row.change < 0
    ? change > 0 && withoutLargest > 0
    : row.change > 0 && change < 0 && withoutLargest < 0);
  return { ...row, otherApps: peers.length, others: peers.length ? totals : null, rose, fell, withoutLargest, opposite };
}

export function storefrontChanges(report: StorefrontReport, metric: SearchMeasure) {
  const groups = new Map<string, RecordRow[]>();
  const coveredIds: string[] = [];
  for (const app of report.groups) {
    if (metric === "downloads" && !app.downloadsComplete) continue;
    coveredIds.push(app.appId);
    for (const row of app.rows) {
      const counts = row[metric];
      if (!counts || (!counts[0] && !counts[1])) continue;
      const group = groups.get(row.country) ?? [];
      group.push({ ...row, appId: app.appId, counts, change: counts[1] - counts[0] });
      groups.set(row.country, group);
    }
  }
  const rows = [...groups.values()].flatMap(group => group.map(row => compare(row, group)));
  rows.sort((a, b) => a.change - b.change || a.country.localeCompare(b.country) || a.appId.localeCompare(b.appId));
  return { covered: coveredIds.length, coveredIds, rows };
}
