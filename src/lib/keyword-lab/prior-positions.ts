import { z } from "zod";
import { berlinDay } from "@/lib/dates";
import { country, term, type Workspace } from "./contract";
import { key, type Sample } from "./engine";

type Point = Workspace["history"][number];

const record = z.strictObject({
  country,
  term,
  rank: z.number().int().positive().nullable(),
  returned: z.number().int().min(0).max(200),
  checkedAt: z.iso.datetime({ precision: 3 }),
}).refine((p) => p.rank === null || p.rank <= p.returned);

const partition = z.strictObject({
  appId: z.string(),
  platform: z.literal("IOS"),
  positions: z.array(record),
});

export function importedPositions(data: unknown, appId: string) {
  const parsed = partition.safeParse(data);
  return parsed.success && parsed.data.appId === appId ? parsed.data.positions : [];
}

// Position-only records have no competitor list. Use them to fill earlier days
// of a measured series, never to score a search, start a watch or replace a day.
export function priorPositions(
  data: unknown,
  appId: string,
  current: Sample[],
  recorded: ReadonlyMap<string, Point>,
  from: string,
): Point[] {
  if (!data || !current.length) return [];

  const latestDay = new Map(current.map((s) => [key(s), s.day]));
  const days = new Map<string, Point>();
  const conflicts = new Set<string>();
  for (const row of importedPositions(data, appId)) {
    const day = berlinDay(new Date(row.checkedAt));
    const query = key(row);
    const id = day + query;
    const latest = latestDay.get(query);
    if (!latest || day < from || day >= latest || recorded.has(id)) continue;

    const prior = days.get(id);
    if (prior?.checkedAt === row.checkedAt && (prior.rank !== row.rank || prior.returned !== row.returned)) {
      conflicts.add(id);
    }
    if (!prior?.checkedAt || row.checkedAt > prior.checkedAt) {
      conflicts.delete(id);
      days.set(id, { ...row, day, source: "catalog-position" });
    }
  }
  return [...days].filter(([id]) => !conflicts.has(id)).map(([, row]) => row);
}
