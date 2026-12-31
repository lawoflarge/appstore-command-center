import { z } from "zod";
import { berlinDay } from "@/lib/dates";
import { catalog, result, summarize } from "@/lib/keyword-lab/catalog";
import type { KeywordRank } from "@/lib/store/paths";

// Ranks require a complete ordered list of IDs, even when title or rating
// details are absent. An inconsistent response must not replace a good check.
const positions = z.object({
  resultCount: z.number().int().optional(),
  results: z.array(result.pick({ trackId: true })).max(200),
}).refine(({ results, resultCount }) =>
  (resultCount === undefined || resultCount === results.length) &&
  new Set(results.map(r => r.trackId)).size === results.length);

export async function collectKeywordRanks(
  appId: string, watch: { term: string; country: string }[],
): Promise<{ rows: KeywordRank[]; error?: string }> {
  const rows: KeywordRank[] = [];
  let error: string | undefined;
  for (const w of watch) {
    const q = new URLSearchParams({
      term: w.term, country: w.country, entity: "software", limit: "200",
    });
    try {
      const res = await fetch(`https://itunes.apple.com/search?${q}`, {
        cache: "no-store", signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        error = `Apple search returned HTTP ${res.status}`;
        if (res.status === 429) break;
        continue;
      }
      const payload: unknown = await res.json();
      const { results } = positions.parse(payload);
      const at = new Date();
      const checkedAt = at.toISOString();
      const parsed = catalog.safeParse(payload);
      if (parsed.success) {
        rows.push(summarize({ ...parsed.data, checkedAt }, appId, w.country, w.term));
      } else {
        const idx = results.findIndex(r => String(r.trackId) === appId);
        rows.push({
          day: berlinDay(at), checkedAt, returned: results.length,
          term: w.term, country: w.country, rank: idx >= 0 ? idx + 1 : null,
        });
      }
    } catch (e) {
      if (e instanceof Error && e.name === "TimeoutError") {
        error = "Apple search timed out";
        break;
      }
      error = "Apple search failed to return a valid result";
    }
  }
  return { rows, error };
}
