import type { SalesDay, AnalyticsDay } from "@/lib/store/paths";
import type { Point } from "@/lib/intelligence/baseline";
import { addDays, dayRange } from "@/lib/dates";

// Choose a single download source per app. Discovery alone cannot displace
// the Sales and Trends fallback, but a confirmed analytics zero can.
export function hasReportedDownloads(rows: AnalyticsDay[]) {
  return rows.some(row => !row.downloadsPending);
}

// Apple reports apps on different schedules. Use the latest day all reporting
// apps share. A new app contributes from its first report, never before transfer.
export function portfolioDownloads(analytics: Record<string, Pick<AnalyticsDay, "day" | "downloads" | "downloadsPending">[]>) {
  const apps = Object.values(analytics).map(rows => {
    const byDay = new Map(rows.filter(r => !r.downloadsPending).map(r => [r.day, r.downloads]));
    return { byDay, first: [...byDay.keys()].sort()[0] };
  }).filter(app => app.byDay.size > 0);
  if (!apps.length) return null;
  const day = [...apps[0].byDay.keys()].sort().reverse().find(d => apps.every(a => a.byDay.has(d)));
  if (!day) return null;
  const downloads = apps.reduce((sum, a) => sum + a.byDay.get(day)!, 0);
  const days = dayRange(addDays(day, -27), day);
  let total28 = 0;
  for (const d of days) {
    const active = apps.filter(a => a.first <= d);
    if (!active.length || active.some(a => !a.byDay.has(d))) {
      return { day, apps: apps.length, downloads, total28: null };
    }
    for (const a of active) total28 += a.byDay.get(d)!;
  }
  return { day, apps: apps.length, downloads, total28 };
}

export function downloadsSeries(sales: SalesDay[]): Point[] {
  return [...sales].sort((a, b) => a.day.localeCompare(b.day))
    .map((s) => ({ day: s.day, value: s.total }));
}

export function totals(sales: SalesDay[], day: string) {
  const sorted = [...sales].sort((a, b) => a.day.localeCompare(b.day));
  const total = sorted.reduce((s, d) => s + d.total, 0);
  const idx = sorted.findIndex((s) => s.day === day);
  // null (not 0) when the app has no report for `day` — lets callers show "N/A" instead of a
  // misleading 0, and keeps the latest-day stat honest when an app lags behind the others.
  const today = idx >= 0 ? sorted[idx].total : null;
  const prev = idx > 0 ? sorted[idx - 1].total : 0;
  const deltaPct = today !== null && prev > 0 ? Math.round(((today - prev) / prev) * 100) : 0;
  return { total, today, prev, deltaPct };
}

// AnalyticsDay.downloads matches ASC "Analytics → Overview". Sales TSV is the
// finance report; for free apps it's commonly empty and always lags ~24h, so
// callers should prefer analytics whenever it has rows.
export function analyticsDownloadsSeries(rows: AnalyticsDay[]): Point[] {
  return rows.filter(r => !r.downloadsPending).sort((a, b) => a.day.localeCompare(b.day))
    .map((r) => ({ day: r.day, value: r.downloads }));
}

export function analyticsTotals(rows: AnalyticsDay[], day: string) {
  const sorted = rows.filter(r => !r.downloadsPending).sort((a, b) => a.day.localeCompare(b.day));
  const total = sorted.reduce((s, d) => s + d.downloads, 0);
  const idx = sorted.findIndex((r) => r.day === day);
  // null (not 0) when the app has no report for `day` — see totals() above.
  const today = idx >= 0 ? sorted[idx].downloads : null;
  const prev = idx > 0 ? sorted[idx - 1].downloads : 0;
  const deltaPct = today !== null && prev > 0 ? Math.round(((today - prev) / prev) * 100) : 0;
  return { total, today, prev, deltaPct };
}
