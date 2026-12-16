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
      rows.push({ day, term: w.term, country: w.country, rank: idx >= 0 ? idx + 1 : null });
    } catch {
      error = "Apple search failed to return a valid result";
    }
  }
  return { rows, error };
}
