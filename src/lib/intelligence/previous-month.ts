import { addDays } from "@/lib/dates";
import { sourceTotals } from "@/lib/sources/analytics";
import type { AnalyticsDay } from "@/lib/store/paths";
import { reportedDownloads } from "./funnel";

type DownloadDay = Pick<AnalyticsDay, "day" | "downloads" | "downloadsProcessed" | "downloadsPending" | "bySource">;

// Keep the month that just ended visible as Apple delivers the last reports.
// Only dated observations count. Neither forecasts nor anomaly history enter here.
export function previousMonth(rows: DownloadDay[], day: string, countFrom?: string) {
  const end = addDays(day.slice(0, 7) + "-01", -1);
  const first = end.slice(0, 7) + "-01";
  const start = countFrom && countFrom > first ? countFrom : first;
  const dates = new Map<string, DownloadDay | null>();
  for (const row of rows) {
    if (row.day < start || row.day > end || !reportedDownloads(row, day)) continue;
    // The store normally writes once per date. Don't guess between conflicting rows.
    dates.set(row.day, dates.has(row.day) ? null : row);
  }
  const reports = [...dates.values()].filter(r => r !== null);
  if (!reports.length) return null;
  const downloads = reports.reduce((sum, r) => sum + r.downloads, 0);
  const totals = sourceTotals(reports);
  const sources = totals ? {
    search: totals.get("App Store search") ?? 0,
    browse: totals.get("App Store browse") ?? 0,
    app: totals.get("App referrer") ?? 0,
    web: totals.get("Web referrer") ?? 0,
    other: (totals.get("Unavailable") ?? 0) + (totals.get("Institutional purchase") ?? 0),
  } : null;
  return {
    end, through: reports.map(r => r.day).sort().at(-1)!,
    reported: reports.length, days: Number(end.slice(8)) - Number(start.slice(8)) + 1,
    downloads, sources,
  };
}

export type ReportedMonth = NonNullable<ReturnType<typeof previousMonth>>;
