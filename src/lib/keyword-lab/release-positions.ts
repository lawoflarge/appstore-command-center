import { z } from "zod";
import { berlinDay, ymd } from "@/lib/dates";
import { country, term, type Workspace } from "./contract";
import { key } from "./engine";
import { compareLineups, competitionSummary, readLineup, type Lineup } from "./competitor-summary";
import { marketEvidence, type RecentSearch } from "./market-evidence";
import { matchingPositions, recheckSummary, topTenSummary, type PositionQuery } from "./position-summary";

export type ReleaseWindow = {
  baseline: string;
  version: string;
  release: string;
  from: string;
  through: string;
  days: 7 | 28;
  overlap: boolean;
  // Only present for comparisons limited to the two consecutive releases.
  boundaries?: { baseline: string | null; next: string | null; sameDay: boolean };
};

const point = z.object({
  country,
  term,
  rank: z.number().int().positive().nullable(),
  returned: z.number().int().min(0).max(200),
  checkedAt: z.iso.datetime({ precision: 3 }),
  source: z.enum(["catalog-position", "sample"]).default("sample"),
}).refine((p) => p.rank === null || p.rank <= p.returned);

type Point = z.output<typeof point> & { lineup?: Lineup | null };
type Side = Omit<Point, "term" | "country" | "lineup"> & { observedDays: number };

function latestSide(days: Point[]): Side | null {
  const p = days.at(-1);
  return p ? {
    rank: p.rank, returned: p.returned, checkedAt: p.checkedAt, source: p.source, observedDays: days.length,
  } : null;
}

const order = ["left", "down", "entered", "up", "same", "shorter", "empty", "outside", "missingAfter", "missingBefore"] as const;

function status(before: Side | null, after: Side | null): (typeof order)[number] {
  if (!before) return "missingBefore";
  if (!after) return "missingAfter";
  if (!before.returned || !after.returned) return "empty";
  if (before.rank === null) {
    if (after.rank === null) return "outside";
    return after.rank <= before.returned ? "entered" : "shorter";
  }
  if (after.rank === null) return before.rank <= after.returned ? "left" : "shorter";
  return after.rank < before.rank ? "up" : after.rank > before.rank ? "down" : "same";
}

type Recheck = "unconfirmed" | "backIn" | "stayedOut" | "held" | "freshExit" | "stayedIn" | "backOut" | "freshEntry" | "alwaysOutside";

// A top-ten change can be checked again only with two distinct dates
// after release. Keep a weak reading visible instead of skipping over it.
function recheck(before: Side | null, previous: Side | null, latest: Side | null): Recheck | null {
  if (!before || before.returned < 10) return null;
  const inside = (p: Side) => p.rank !== null && p.rank <= 10;
  const usable = (p: Side | null): p is Side => !!p && p.returned >= 10 && status(before, p) !== "shorter";
  if (!usable(previous) || !usable(latest)) {
    const only = usable(previous) ? previous : usable(latest) ? latest : null;
    return only && inside(before) !== inside(only) ? "unconfirmed" : null;
  }
  if (inside(before)) {
    if (!inside(previous)) return inside(latest) ? "backIn" : "stayedOut";
    return inside(latest) ? "held" : "freshExit";
  }
  if (inside(previous)) return inside(latest) ? "stayedIn" : "backOut";
  return inside(latest) ? "freshEntry" : "alwaysOutside";
}

// The stored day is Berlin time. Select observations by their UTC instant
// for both release windows and individual Apple reporting dates.
export function dailyPositions(
  history: Workspace["history"],
  window: { from: string; through: string; release?: string; country?: string },
  now: Date,
  owner?: string,
) {
  const series = new Map<string, Map<string, Point>>();
  const conflicts = new Set<Point>();
  for (const raw of history) {
    const parsed = point.safeParse(raw);
    if (!parsed.success) continue;
    const p: Point = parsed.data;
    if (window.country && window.country !== p.country) continue;
    const at = new Date(p.checkedAt);
    const date = p.checkedAt.slice(0, 10);
    if (date === window.release || date < window.from || date > window.through ||
        !Number.isFinite(+at) || at > now || raw.day !== berlinDay(at)) continue;
    const id = key(p);
    const dates = series.get(id) ?? new Map<string, Point>();
    const previous = dates.get(date);
    // A regular check wins over imported history on the same UTC day.
    if (previous?.source === "sample" && p.source === "catalog-position") continue;
    if (owner && p.source === "sample") p.lineup = readLineup(raw, owner, p.rank, p.returned);
    if (!previous || previous.source !== p.source || previous.checkedAt < p.checkedAt) {
      if (previous) conflicts.delete(previous);
      dates.set(date, p);
    } else if (p.checkedAt === previous.checkedAt && (p.rank !== previous.rank || p.returned !== previous.returned)) {
      conflicts.add(previous);
    } else if (p.checkedAt === previous.checkedAt && previous.lineup?.some((app, i) => app.id !== p.lineup?.[i].id)) {
      // A disputed lineup does not invalidate an otherwise consistent rank.
      previous.lineup = null;
    }
    series.set(id, dates);
  }
  for (const p of conflicts) series.get(key(p))?.delete(p.checkedAt.slice(0, 10));
  return { series, conflicts: conflicts.size };
}

export function comparePositions(history: Workspace["history"], window: ReleaseWindow, now: Date, owner?: string) {
  const { series, conflicts } = dailyPositions(history, window, now, owner);
  const rows = [...series.values()].flatMap((dates) => {
    const points = [...dates.values()].sort((a, b) => a.checkedAt.localeCompare(b.checkedAt));
    const last = points.at(-1);
    if (!last) return [];
    const earlier = points.filter((s) => s.checkedAt.slice(0, 10) < window.release);
    const before = latestSide(earlier);
    const later = points.filter((s) => s.checkedAt.slice(0, 10) > window.release);
    const previousAfter = latestSide(later.slice(-2, -1));
    const after = latestSide(later);
    const change = before?.rank != null && after?.rank != null ? before.rank - after.rank : null;
    return [{
      term: last.term, country: last.country, before, previousAfter, after, change,
      status: status(before, after), recheck: recheck(before, previousAfter, after),
      competition: owner ? compareLineups(owner, earlier.at(-1)?.lineup, later.at(-2)?.lineup, later.at(-1)?.lineup) : null,
    }];
  }).sort((a, b) =>
    order.indexOf(a.status) - order.indexOf(b.status) ||
    Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0) ||
    (a.before?.rank ?? a.after?.rank ?? 201) - (b.before?.rank ?? b.after?.rank ?? 201) ||
    key(a).localeCompare(key(b)),
  );
  return { ...window, open: window.through > window.release && ymd(now) <= window.through, asOf: now.toISOString(), conflicts, rows };
}

export type PositionReport = ReturnType<typeof comparePositions> & { recentSearch?: RecentSearch | null };

export function positionPage(
  report: PositionReport, country: string | undefined, offset: number, limit: number, query: PositionQuery = {},
) {
  const { rows, conflicts, recentSearch, ...window } = report;
  const matching = matchingPositions(rows, country, query);
  const counts: Record<string, number> = {};
  for (const row of matching) counts[row.status] = (counts[row.status] ?? 0) + 1;
  return {
    ...window, allStorefrontConflicts: conflicts, country: country ?? null, counts, total: matching.length, offset,
    ...(query.term ? { term: query.term, exact: query.exact ?? false } : {}),
    topTen: topTenSummary(matching), rechecks: recheckSummary(matching), competition: competitionSummary(matching),
    ...(recentSearch !== undefined ? { recentSearch: recentSearch && marketEvidence(recentSearch, matching) } : {}),
    rows: matching.slice(offset, offset + limit),
  };
}
