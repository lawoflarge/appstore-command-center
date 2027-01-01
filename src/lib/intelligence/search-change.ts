import type { SearchMarkets } from "./search-markets";

export function searchChange(rows: SearchMarkets["rows"], metric: "views" | "downloads") {
  let before = 0, after = 0, comparable = 0;
  let priorImpressions = 0, currentImpressions = 0;
  let priorEvents = 0, currentEvents = 0, expected = 0;

  for (const row of rows) {
    const events = row[metric];
    if (!events) return;
    before += events[0];
    after += events[1];

    const [prior, current] = row.impressions;
    if (!prior || !current) continue;
    comparable++;
    priorImpressions += prior;
    currentImpressions += current;
    priorEvents += events[0];
    currentEvents += events[1];
    expected += events[0] * current / prior;
  }
  if (!comparable) return;

  // Apply the prior overall rate, then each country's prior rate, to current impressions.
  const scaled = priorEvents * currentImpressions / priorImpressions;
  return {
    before, after, comparable,
    volume: scaled - priorEvents,
    mix: expected - scaled,
    rate: currentEvents - expected,
    unmatched: (after - before) - (currentEvents - priorEvents),
  };
}
