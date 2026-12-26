import { catalog, summarize } from "@/lib/keyword-lab/catalog";
import type { KeywordRank } from "@/lib/store/paths";

export async function collectKeywordRanks(
  appId: string, watch: { term: string; country: string }[], day: string,
): Promise<{ rows: KeywordRank[]; error?: string }> {
  const rows: KeywordRank[] = [];
  let error: string | undefined;
  for (const w of watch) {
    const q = new URLSearchParams({
      term: w.term, country: w.country, entity: "software", limit: "200",
    });
    try {
      const res = await fetch(`https://itunes.apple.com/search?${q}`, { cache: "no-store" });
      if (!res.ok) {
        error = `Apple search returned HTTP ${res.status}`;
        if (res.status === 429) break;
        continue;
      }
      const j = (await res.json()) as { results: { trackId: number }[] };
      const idx = j.results.findIndex((r) => String(r.trackId) === appId);
      // Reuse the scheduled query. Older responses without competition fields
      // still yield a rank and add no catalog data to the existing row.
      const parsed = catalog.safeParse(j);
      const sample = parsed.success && parsed.data.resultCount === j.results.length
        ? summarize({ ...parsed.data, checkedAt: new Date().toISOString() }, appId, w.country, w.term)
        : undefined;
      const row = { ...sample, day, term: w.term, country: w.country, rank: idx >= 0 ? idx + 1 : null };
      rows.push(row);
    } catch {
      error = "Apple search failed to return a valid result";
    }
  }
  return { rows, error };
}
