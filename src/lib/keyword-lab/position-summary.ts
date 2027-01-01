import { fold } from "./engine";
import type { PositionReport } from "./release-positions";

type Row = PositionReport["rows"][number];

export type PositionQuery = { term?: string; exact?: boolean };

export function matchingPositions(rows: Row[], country: string | undefined, { term, exact }: PositionQuery) {
  const query = fold(term ?? "");
  return rows.filter((row) => {
    if (country && row.country !== country) return false;
    if (!query) return true;
    const phrase = fold(row.term);
    return exact ? phrase === query : phrase.includes(query);
  });
}

export function topTenOutcome({ before, after, status }: Row) {
  // Keep the denominator identical to the usable movement rows, including
  // two nonempty samples that both omit the app.
  if (!before?.returned || !after?.returned || status === "shorter") return null;
  const was = before.rank !== null && before.rank <= 10;
  const now = after.rank !== null && after.rank <= 10;
  return was ? now ? "Held" : "Exit" : now ? "Entry" : "Outside both";
}

export function fullLists(row: Row) {
  return (row.before?.returned ?? 0) >= 10 && (row.after?.returned ?? 0) >= 10;
}

function totals() {
  return { pairs: 0, before: 0, after: 0, entries: 0, exits: 0 };
}

type Counts = ReturnType<typeof totals>;

function add(count: Counts, outcome: NonNullable<ReturnType<typeof topTenOutcome>>) {
  count.pairs++;
  if (outcome === "Held" || outcome === "Exit") count.before++;
  if (outcome === "Held" || outcome === "Entry") count.after++;
  if (outcome === "Entry") count.entries++;
  if (outcome === "Exit") count.exits++;
}

export function topTenSummary(rows: Row[]) {
  const observed = totals(), full = totals();
  const phrases = new Map<string, Counts & { term: string }>();
  for (const row of rows) {
    const outcome = topTenOutcome(row);
    if (!outcome) continue;
    add(observed, outcome);
    if (!fullLists(row)) continue;
    add(full, outcome);
    // comparePositions supplies one observation per folded query and storefront.
    const key = fold(row.term);
    const group = phrases.get(key) ?? { ...totals(), term: row.term };
    add(group, outcome);
    phrases.set(key, group);
  }
  const declines = [...phrases.values()].filter((g) => g.pairs > 1 && g.exits > g.entries);
  declines.sort((a, b) => (b.exits - b.entries) - (a.exits - a.entries) ||
    b.exits - a.exits || fold(a.term).localeCompare(fold(b.term), "en"));
  return {
    observed: observed.pairs ? observed : null,
    fullLists: full.pairs ? full : null,
    largestRepeatedLoss: declines[0] ?? null,
  };
}

export function recheckSummary(rows: Row[]) {
  const counts = {
    compared: 0, stayedOut: 0, backIn: 0, stayedIn: 0, backOut: 0,
    freshEntry: 0, freshExit: 0, held: 0, alwaysOutside: 0, unconfirmed: 0,
  };
  for (const row of rows) {
    if (!row.recheck) continue;
    counts[row.recheck]++;
    if (row.recheck !== "unconfirmed") counts.compared++;
  }
  return counts;
}
