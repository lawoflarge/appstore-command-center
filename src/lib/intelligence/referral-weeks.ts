import { addDays } from "@/lib/dates";
import { reportedDownloads } from "./funnel";
import { sourceTotals } from "@/lib/sources/analytics";
import type { AnalyticsDay } from "@/lib/store/paths";

// Apple publishes its detailed Monday–Sunday week the following Friday.
// "today" is the Berlin calendar day. The report dates are provider day keys.
export function referralMondays(today: string) {
  const weekday = new Date(today + "T00:00:00Z").getUTCDay();
  const lastFriday = addDays(today, -((weekday + 2) % 7));
  return [0, 7, 14, 21].map(offset => addDays(lastFriday, -11 - offset));
}

export function referralWeeks(rows: AnalyticsDay[], today: string) {
  return referralMondays(today).map(start => {
    const end = addDays(start, 6);
    const week = rows.filter(r => r.day >= start && r.day <= end).sort((a, b) => a.day.localeCompare(b.day));
    const complete = week.length === 7 && week.every((r, i) => r.day === addDays(start, i) && reportedDownloads(r, today));
    const sources = complete ? sourceTotals(week) : undefined;
    return {
      start, end,
      apps: sources ? sources.get("App referrer") ?? 0 : null,
      web: sources ? sources.get("Web referrer") ?? 0 : null,
    };
  });
}
