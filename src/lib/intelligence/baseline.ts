import { addDays } from "@/lib/dates";

export interface Point { day: string; value: number; }

// Keep the report's calendar month and the preceding one together, even
// when Apple is still reporting December in a January snapshot.
export function reportMonths(day: string, countFrom?: string) {
  const month = day.slice(0, 7);
  return [addDays(month + "-01", -1).slice(0, 7), month]
    .filter(m => !countFrom || m >= countFrom.slice(0, 7));
}

const utcDow = (day: string) => new Date(day + "T00:00:00Z").getUTCDay();

export function priorWeekdays<T extends { day: string }>(series: T[], day: string) {
  const dow = utcDow(day);
  return series.filter(p => p.day < day && utcDow(p.day) === dow);
}

export function zScore(series: Point[], day: string):
  { z: number; baseline: number; std: number; weekdayCount: number } | null {
  const prior = priorWeekdays(series, day);
  if (prior.length < 3) return null;
  const cur = series.find((p) => p.day === day);
  if (!cur) return null;
  const mean = prior.reduce((s, p) => s + p.value, 0) / prior.length;
  const variance = prior.reduce((s, p) => s + (p.value - mean) ** 2, 0) / prior.length;
  const std = Math.sqrt(variance) || 1;
  return { z: (cur.value - mean) / std, baseline: mean, std, weekdayCount: prior.length };
}
