import { z } from "zod";
import type { Review } from "@/lib/store/paths";

const reviewSchema = z.object({
  id: z.string().min(1),
  attributes: z.object({
    rating: z.number().int().min(1).max(5),
    title: z.string().nullish(),
    body: z.string().nullish(),
    reviewerNickname: z.string().nullish(),
    territory: z.string().nullish(),
    createdDate: z.iso.datetime({ offset: true }),
  }),
  relationships: z.object({
    response: z.object({ data: z.object({ id: z.string().min(1) }).nullable() }),
  }),
});

export function mapReviews(rows: unknown[]): Review[] {
  const seen = new Set<string>();
  return rows.map((row) => {
    const parsed = reviewSchema.safeParse(row);
    if (!parsed.success || seen.has(parsed.data.id)) throw new Error("Incomplete or duplicate App Store review");
    const { id, attributes, relationships } = parsed.data;
    seen.add(id);
    return {
      id,
      rating: attributes.rating,
      title: attributes.title ?? "",
      body: attributes.body ?? "",
      reviewer: attributes.reviewerNickname ?? "",
      territory: attributes.territory ?? "",
      createdDate: attributes.createdDate,
      responded: relationships.response.data !== null,
    };
  });
}

export function newestFirst(a: Review, b: Review): number {
  return Date.parse(b.createdDate) - Date.parse(a.createdDate);
}

// Only a validated, complete snapshot can establish that a review is missing.
// Keep insertion order so unchanged snapshots do not rewrite the data files.
export function mergeReviews(existing: Review[], incoming: Review[]): Review[] {
  const map = new Map<string, Review>();
  for (const r of existing) map.set(r.id, { ...r, archived: true });
  for (const r of incoming) map.set(r.id, r);
  return [...map.values()];
}

export const ascFetchReviews = (key: import("@/lib/asc/jwt").AscKey, appId: string) =>
  async () => (await import("@/lib/asc/client")).ascGetAllPages(
    key, `/v1/apps/${appId}/customerReviews?sort=-createdDate&limit=200&include=response`, { requireTotal: true });
