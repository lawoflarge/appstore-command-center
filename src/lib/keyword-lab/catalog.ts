import { z } from "zod";
import { berlinDay } from "@/lib/dates";
import type { Sample } from "./engine";
export const result = z.object({
  trackId: z.number().int().positive(),
  trackName: z.string().max(300),
  userRatingCount: z.number().int().nonnegative().nullish(),
  averageUserRating: z.number().nullish(),
  primaryGenreName: z.string().optional(),
  version: z.string().optional(),
  currentVersionReleaseDate: z.string().optional(),
  formattedPrice: z.string().optional(),
});
// A duplicated app can push the target down or even replace it in a capped list.
export function validOrder({ results, resultCount }: { results: { trackId: number }[]; resultCount?: number }) {
  return (resultCount === undefined || resultCount === results.length) &&
    new Set(results.map(r => r.trackId)).size === results.length;
}

export const catalog = z.object({ resultCount: z.number().int(), results: z.array(result).max(200) }).refine(validOrder);
export type Catalog = z.infer<typeof catalog> & { checkedAt: string };

export function summarize(hit: Catalog, id: string, country: string, term: string): Sample {
  const i = hit.results.findIndex((r) => String(r.trackId) === id);
  return {
    day: berlinDay(new Date(hit.checkedAt)),
    checkedAt: hit.checkedAt,
    country,
    term,
    rank: i < 0 ? null : i + 1,
    returned: hit.results.length,
    top: hit.results.slice(0, 10).map((r) => ({
      id: String(r.trackId),
      name: r.trackName,
      ratings: r.userRatingCount ?? null,
      stars: r.averageUserRating ?? null,
      genre: r.primaryGenreName ?? "",
      version: r.version ?? "",
      updated: r.currentVersionReleaseDate?.slice(0, 10) ?? "",
      price: r.formattedPrice ?? "",
    })),
  };
}
