import type { Point } from "./baseline";

export interface Forecast {
  soFar: number;
  projected: number;
  band: { low: number; high: number };
  /** Absent on older snapshots, null when Apple has not reported this month. */
  reportedThrough?: string | null;
  reportedDays?: number;
  eligibleDays?: number;
}

const daysInMonthUtc = (day: string) =>
  new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();

export function forecastMonth(series: Point[], asOf: string, countFrom?: string): Forecast {
  const month = asOf.slice(0, 7);
  const firstDay = countFrom && countFrom > `${month}-01` ? countFrom : `${month}-01`;
  const inMonth = series.filter((p) => p.day >= firstDay && p.day <= asOf);
  const reportedThrough = inMonth.map((p) => p.day).sort().at(-1) ?? null;
  const soFar = inMonth.reduce((s, p) => s + p.value, 0);
  const dayNum = Number(asOf.slice(8, 10));
  const totalDays = daysInMonthUtc(asOf);
  const eligibleDays = firstDay > asOf ? 0 : dayNum - Number(firstDay.slice(8, 10)) + 1;
  const perDay = eligibleDays > 0 ? soFar / eligibleDays : 0;
  const projected = soFar + perDay * (totalDays - dayNum);
  const values = inMonth.map((p) => p.value);
  const mean = values.reduce((s, v) => s + v, 0) / (values.length || 1);
  const std = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length || 1));
  const remaining = totalDays - dayNum;
  const margin = 1.96 * std * Math.sqrt(remaining);
  return {
    soFar, projected, reportedThrough, reportedDays: inMonth.length, eligibleDays,
    band: { low: Math.max(soFar, projected - margin), high: projected + margin },
  };
}
