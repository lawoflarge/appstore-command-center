import { z } from "zod";
import { appId } from "./contract";
import { fold } from "./engine";

const ten = z.array(z.object({
  id: appId,
  // Localized catalog titles may carry left/right marks. Strip them for display
  // inside <bdi>, but reject overrides, embeds, isolates and control characters.
  name: z.string().max(200).transform(s => s.replace(/[\u061c\u200e\u200f]/gu, "").trim())
    .pipe(z.string().min(1).regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u)),
})).length(10);
export type Lineup = z.infer<typeof ten>;

// Positions imported without product identities remain useful as ranks.
export function readLineup(raw: object, owner: string, rank: number | null, depth: number) {
  if (depth < 10 || !("top" in raw) || !Array.isArray(raw.top) || raw.top.length !== 10) return null;
  const result = ten.safeParse(raw.top);
  if (!result.success) return null;
  const ids = result.data.map(r => r.id);
  if (new Set(ids).size !== 10 || ids.indexOf(owner) !== (rank && rank <= 10 ? rank - 1 : -1)) return null;
  return result.data;
}

export function compareLineups(
  owner: string, before?: Lineup | null, prior?: Lineup | null, after?: Lineup | null,
) {
  if (!before || !after) return null;
  const peers = before.filter(a => a.id !== owner);
  const entrants = after.flatMap((app, index) => {
    if (app.id === owner || before.some(a => a.id === app.id)) return [];
    const seen = prior?.findIndex(a => a.id === app.id) ?? -1;
    return [{ ...app, rank: index + 1, priorRank: seen < 0 ? null : seen + 1 }];
  });
  return {
    original: peers.length, retained: peers.filter(a => after.some(b => b.id === a.id)).length,
    rechecked: !!prior, entrants,
  };
}

type Row = {
  term: string; country: string; recheck: string | null;
  competition?: ReturnType<typeof compareLineups>;
};

// Release rows have one record per folded phrase and storefront. Count each
// entrant against the stores with all three lineups for that particular phrase.
export function competitionSummary(rows: Row[]) {
  let compared = 0, rechecked = 0, sustainedExits = 0, soleExit = 0, oneOtherExit = 0;
  const byTerm = new Map<string, Row[]>();
  for (const row of rows) {
    const c = row.competition;
    if (!c) continue;
    compared++;
    if (row.recheck === "stayedOut") {
      sustainedExits++;
      if (c.retained === c.original) soleExit++;
      if (c.retained === c.original - 1) oneOtherExit++;
    }
    if (!c.rechecked) continue;
    rechecked++;
    const key = fold(row.term);
    const group = byTerm.get(key) ?? [];
    group.push(row);
    byTerm.set(key, group);
  }

  type Entry = {
    id: string; name: string; term: string; markets: number; eligible: number;
    exits: number; eligibleExits: number; held: number; eligibleHeld: number;
  };
  const repeats: Entry[] = [];
  for (const group of byTerm.values()) {
    if (group.length < 2) continue;
    const entries = new Map<string, Entry>();
    const eligibleExits = group.filter(r => r.recheck === "stayedOut").length;
    const eligibleHeld = group.filter(r => r.recheck === "held").length;
    for (const row of group) {
      for (const app of row.competition?.entrants ?? []) {
        if (app.priorRank === null) continue;
        const entry = entries.get(app.id) ?? {
          id: app.id, name: app.name, term: row.term, markets: 0, eligible: group.length,
          exits: 0, eligibleExits, held: 0, eligibleHeld,
        };
        entry.markets++;
        if (row.recheck === "stayedOut") entry.exits++;
        if (row.recheck === "held") entry.held++;
        entries.set(app.id, entry);
      }
    }
    for (const entry of entries.values()) if (entry.markets >= 2) repeats.push(entry);
  }
  repeats.sort((a, b) => b.markets - a.markets || b.eligible - a.eligible ||
    a.id.localeCompare(b.id) || a.term.localeCompare(b.term));
  return { compared, rechecked, sustainedExits, soleExit, oneOtherExit, repeatedEntrant: repeats[0] ?? null };
}
