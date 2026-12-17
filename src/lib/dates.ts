export function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(day: string, delta: number): string {
  const d = new Date(day + "T00:00:00.000Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return ymd(d);
}

export function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  let cur = from;
  while (cur <= to) { out.push(cur); cur = addDays(cur, 1); }
  return out;
}

// Instants belong on the operator's Berlin calendar. Apple and Google day keys
// already describe reporting periods. Never reinterpret them as local instants.
export const BERLIN_TIME_ZONE = "Europe/Berlin";
const calendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: BERLIN_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
});
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: BERLIN_TIME_ZONE, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  hourCycle: "h23", timeZoneName: "short",
});

export function berlinDay(instant = new Date()): string {
  return calendar.format(instant);
}

export function berlinTime(iso: string): string {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? clock.format(at) : "";
}

export function reviewDay(createdDate: string): string {
  if (createdDate.length === 10) return createdDate;
  const at = new Date(createdDate);
  return Number.isFinite(at.getTime()) ? berlinDay(at) : createdDate.slice(0, 10);
}

/**
 * Keep only the rows that belong in `monthStart`'s month (YYYY-MM). Use when flattening
 * partitioned month files: Apple's rolling analytics window can spill a previous month's days into
 * the current month file, so the same day would otherwise appear in two files and be double-counted
 * (funnel/breakdowns) or resolve to a stale value (last-write-wins). Filtering each file to its own
 * month makes every day canonical to exactly one file.
 */
export function rowsInMonth<T extends { day: string }>(rows: T[], monthStart: string): T[] {
  const m = monthStart.slice(0, 7);
  return rows.filter((r) => r.day.slice(0, 7) === m);
}

/**
 * Inclusive ascending list of YYYY-MM months from `fromMonth` to `toMonth`, capped at `cap`
 * months (default 18) so a missing or garbage `from` can't fan out into hundreds of file reads.
 * Used to sum an app's lifetime totals across its monthly partition files (from `firstSeen`).
 */
export function monthsBetween(fromMonth: string, toMonth: string, cap = 18): string[] {
  const out: string[] = [];
  let [y, m] = toMonth.split("-").map(Number);
  for (let i = 0; i < cap; i++) {
    const cur = `${y}-${String(m).padStart(2, "0")}`;
    out.unshift(cur);
    if (cur <= fromMonth) break;
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}
