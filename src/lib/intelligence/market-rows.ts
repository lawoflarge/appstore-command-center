import { z } from "zod";

// Persisted snapshots can predate today's contract. Check the whole app
// before sending just these aggregate fields across the client boundary.
const pair = z.tuple([z.int().nonnegative(), z.int().nonnegative()]);
const breakdown = z.object({
  through: z.string(),
  downloadsComplete: z.boolean(),
  rows: z.array(z.object({
    country: z.string().regex(/^[A-Z]{2}$/),
    impressions: pair,
    views: pair,
    downloads: pair.optional(),
    pages: z.object({ list: pair, product: pair, other: pair }).optional().catch(undefined),
  })).max(26 * 26),
}).refine(group =>
  group.rows.every(row => group.downloadsComplete === Boolean(row.downloads)) &&
  new Set(group.rows.map(row => row.country)).size === group.rows.length);

export function checkedRows(value: unknown) {
  const result = breakdown.safeParse(value);
  if (!result.success) return;
  const group = result.data;
  // Page types are all-or-nothing for the app. A bad split should
  // never hide a valid country total or create a synthetic zero.
  const reconciled = group.downloadsComplete && group.rows.every(({ pages, downloads }) =>
    pages && downloads?.every((count, i) => pages.list[i] + pages.product[i] + pages.other[i] === count));
  if (!reconciled) for (const row of group.rows) delete row.pages;
  return group;
}
