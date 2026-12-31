import { isCalendarDay } from "@/lib/countFrom";
import { berlinDay } from "@/lib/dates";
import type { AppConfig, KeywordRank } from "@/lib/store/paths";

type Watch = AppConfig["keywords"][number];

/** A malformed saved watch should not prevent a portfolio refresh. */
export function keywordWatches(value: unknown): Watch[] {
  if (!Array.isArray(value)) return [];
  return value.filter((w): w is Watch =>
    w != null && typeof w.term === "string" && w.term.trim().length > 0 &&
    typeof w.country === "string" && /^[a-z]{2}$/i.test(w.country));
}

export interface Opportunity {
  term: string; country: string; rank: number;
  trend: "improving" | "declining" | "flat" | "baseline";
  day?: string;
  previous?: { day: string; rank: number };
}

// On a tie, the caller passes the preferred observation second.
export function latestRank<T extends KeywordRank>(previous: T, incoming: T): T {
  const a = Date.parse(previous.checkedAt ?? "");
  const b = Date.parse(incoming.checkedAt ?? "");
  return Number.isFinite(a) && (!Number.isFinite(b) || a > b) ? previous : incoming;
}

export function isRankObservation(row: KeywordRank): boolean {
  if (!row || typeof row.term !== "string" || typeof row.country !== "string" || !isCalendarDay(row.day)) return false;
  if (row.checkedAt !== undefined) {
    if (typeof row.checkedAt !== "string") return false;
    const at = new Date(row.checkedAt);
    if (!Number.isFinite(at.getTime()) || berlinDay(at) !== row.day) return false;
  }
  const depth = row.returned === undefined ? 200 : row.returned;
  return Number.isInteger(depth) && depth >= 0 && depth <= 200 &&
    (row.rank === null || (Number.isInteger(row.rank) && row.rank >= 1 && row.rank <= depth));
}

function ranked(row: KeywordRank): row is KeywordRank & { rank: number } {
  return isRankObservation(row) && row.rank != null;
}

export function keywordOpportunities(hist: KeywordRank[], day: string): Opportunity[] {
  return hist.filter(ranked)
    .filter(h => h.day === day && h.rank >= 8 && h.rank <= 25)
    .map<Opportunity>((t) => {
      // A check outside the results interrupts a trend, even if an older check ranked.
      const prev = hist
        .filter(h => h.term === t.term && h.country === t.country && h.day < day)
        .sort((a, b) => b.day.localeCompare(a.day))[0];
      const current = { term: t.term, country: t.country, rank: t.rank, day };
      if (!prev || !ranked(prev)) return { ...current, trend: "baseline" };
      const change = prev.rank - t.rank;
      return {
        ...current, previous: { day: prev.day, rank: prev.rank },
        trend: change > 1 ? "improving" : change < -1 ? "declining" : "flat",
      };
    })
    .sort((a, b) => a.rank - b.rank);
}
