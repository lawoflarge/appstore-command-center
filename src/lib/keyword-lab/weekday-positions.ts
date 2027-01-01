import { isCalendarDay } from "@/lib/countFrom";
import { addDays, berlinDay, ymd } from "@/lib/dates";
import type { Workspace } from "./contract";
import { dailyPositions } from "./release-positions";

export function weekdayWindow(dates: string[], now: Date) {
  // Both weeks must fit inside the same 90 Berlin days loaded by the workspace.
  if (!Array.isArray(dates) || !dates.length || dates.length > 7) throw Error("Invalid dates");
  for (const [i, date] of dates.entries()) {
    if (!isCalendarDay(date) || (i > 0 && date <= dates[i - 1])) throw Error("Invalid dates");
  }
  const weekdays = dates.map((after) => ({ before: addDays(after, -7), after }));
  const from = weekdays[0].before, through = dates[dates.length - 1];
  if (from < addDays(berlinDay(now), -89) || through > ymd(now) || through > addDays(dates[0], 6))
    throw Error("Dates outside comparison window");
  return { from, through, weekdays };
}

export function compareWeekdays(
  history: Workspace["history"], country: string, window: ReturnType<typeof weekdayWindow>, now: Date,
) {
  const { series } = dailyPositions(history, { ...window, country }, now);
  const earlier = new Set<string>(), later = new Set<string>(), matched = new Set<string>();
  const pairs = window.weekdays.flatMap(({ before, after }) => {
    const rows = [];
    for (const [id, daily] of series) {
      const a = daily.get(before), b = daily.get(after);
      if (a?.rank != null) earlier.add(id);
      if (b?.rank != null) later.add(id);
      if (a?.rank == null || b?.rank == null) continue;
      matched.add(id);
      rows.push({
        term: b.term,
        before: { rank: a.rank, returned: a.returned, checkedAt: a.checkedAt, source: a.source },
        after: { rank: b.rank, returned: b.returned, checkedAt: b.checkedAt, source: b.source },
      });
    }
    return rows.sort((a, b) => a.term.localeCompare(b.term, "en"));
  });
  // A term can appear in both weeks without a matching weekday. Show its
  // last visible check once, never a change between unrelated dates.
  const selected = new Set(window.weekdays.flatMap(day => [day.before, day.after]));
  const unpaired = [...series].flatMap(([id, daily]) => {
    if (matched.has(id)) return [];
    const last = [...daily.values()]
      .filter(p => p.rank !== null && selected.has(p.checkedAt.slice(0, 10)))
      .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];
    if (last?.rank == null) return [];
    const { term, rank, returned, checkedAt, source } = last;
    return [{ term, rank, returned, checkedAt, source }];
  }).sort((a, b) => a.term.localeCompare(b.term, "en"));
  return { earlier: earlier.size, later: later.size, matched: matched.size, pairs, unpaired };
}
