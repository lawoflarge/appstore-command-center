import { isCalendarDay } from "@/lib/countFrom";
import { zScore, type Point } from "./baseline";

type Release = { version: string; date: string };

export interface Anomaly {
  appId: string; metric: string; day: string;
  direction: "spike" | "drop"; z: number; value: number; baseline: number; cause: string;
  nearRelease: boolean;
  weekdayCount?: number;
  // Read-time only. A complete weekday replay must confirm a small drop.
  watchOnly?: true;
  release?: Release;
}

// Older snapshots inferred causality from releases up to two days in the future.
// Rebuild the text from dated observations, never from that cached conclusion.
export function releaseContext(day: string, releases: Release[], countFrom?: string) {
  const release = releases.filter(r => {
    if (!isCalendarDay(day) || !isCalendarDay(r?.date) || typeof r.version !== "string" ||
        (countFrom && r.date < countFrom)) return false;
    const age = (Date.parse(day) - Date.parse(r.date)) / 86400000;
    return age >= 0 && age <= 2 && /^\d+(?:\.\d+){0,2}$/.test(r.version);
  }).sort((a, b) => b.date.localeCompare(a.date))[0];
  const cause = release
    ? `Apple lists the ${release.version} release on ${release.date} (Berlin)`
    : "Release timing is unverified";
  return { cause, nearRelease: !!release, release };
}

export function anomalyDetail(a: Anomaly) {
  const weekday = isCalendarDay(a.day)
    ? new Date(a.day + "T00:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })
    : "matching weekday";
  const days = a.weekdayCount
    ? `${a.weekdayCount} earlier ${weekday}s with reports`
    : "matching weekdays with reports";
  const baseline = a.baseline.toLocaleString("en-US", { maximumFractionDigits: 1 });
  const context = releaseContext(a.day, a.release ? [a.release] : []);
  return `${a.day} had ${a.value.toLocaleString("en-US")} first ${a.value === 1 ? "download" : "downloads"}. The average across ${days} was ${baseline}. ${context.cause}.`;
}

export function detectAnomalies(input: {
  appId: string; metric: string; series: Point[]; day: string;
  releases: Release[];
}): Anomaly | null {
  const z = zScore(input.series, input.day);
  if (!z || Math.abs(z.z) < 2.5) return null;
  const value = input.series.find((p) => p.day === input.day)!.value;
  return {
    appId: input.appId, metric: input.metric, day: input.day,
    direction: z.z < 0 ? "drop" : "spike", z: z.z, value,
    baseline: z.baseline, weekdayCount: z.weekdayCount,
    ...releaseContext(input.day, input.releases),
  };
}
