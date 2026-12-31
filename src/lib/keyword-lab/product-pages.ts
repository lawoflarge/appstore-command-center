import { z } from "zod";
import { env } from "@/env";
import { ascGetJson } from "@/lib/asc/client";
import { ascKeyFromEnv, type AscKey } from "@/lib/asc/jwt";
import { locale } from "./contract";
import type { ProductPage } from "./page-terms";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/);
const unique = (values: string[]) => new Set(values).size === values.length;

// Apply completeness checks to both top-level lists and nested Apple relationships.
// Never follow pagination URLs from the response or report a partial list as empty.
function group<T extends z.ZodType<{ id: string }>>(item: T) {
  return z.object({
    data: z.array(item),
    meta: z.object({ paging: z.object({ total: z.number().int() }) }),
    links: z.object({ next: z.null().optional() }).optional(),
  }).refine(({ data, meta }) => data.length === meta.paging.total && unique(data.map((r) => r.id)));
}

const version = z.object({ id, type: z.literal("appCustomProductPageVersions") });
const keyword = z.object({
  type: z.literal("appKeywords"),
  id: z.string().max(300).refine((value) => value.trim().length > 0 && !/\p{Cc}/u.test(value)),
});
const pages = group(z.object({
  type: z.literal("appCustomProductPages"), id,
  attributes: z.object({ name: z.string().min(1), visible: z.boolean() }),
  relationships: z.object({ appCustomProductPageVersions: group(version) }),
})).and(z.object({
  included: z.array(version.extend({ attributes: z.object({ state: z.string().regex(/^[A-Z_]+$/) }) })).default([]),
}));
const copies = group(z.object({
  type: z.literal("appCustomProductPageLocalizations"), id,
  attributes: z.object({ locale }),
  relationships: z.object({ searchKeywords: group(keyword) }),
})).and(z.object({ included: z.array(keyword).default([]) }));

function complete(expected: string[], included: string[]) {
  const set = new Set(included);
  if (!unique(included) || set.size !== new Set(expected).size || expected.some((x) => !set.has(x)))
    throw Error("Incomplete Apple relationship");
}

async function readLocales(key: AscKey, versionId: string) {
  const url = "/v1/appCustomProductPageVersions/" + versionId +
    "/appCustomProductPageLocalizations?include=searchKeywords&limit[searchKeywords]=50&limit=200";
  const { data, included } = copies.parse(await ascGetJson(key, url));
  const rows = data.map((r) => ({
    locale: r.attributes.locale,
    keywords: r.relationships.searchKeywords.data.map((w) => w.id),
  }));
  if (!unique(rows.map((r) => r.locale))) throw Error("Ambiguous localization");
  complete(rows.flatMap((r) => r.keywords), included.map((w) => w.id));
  return rows;
}

// The app ID has passed the portfolio check. All version IDs come from that app.
export async function productPages(appId: string, batch: number) {
  const key = ascKeyFromEnv(env());
  const url = "/v1/apps/" + appId + "/appCustomProductPages?include=appCustomProductPageVersions" +
    "&limit[appCustomProductPageVersions]=10&limit=200";
  const { data, included } = pages.parse(await ascGetJson(key, url));
  const versionIds = data.flatMap((p) => p.relationships.appCustomProductPageVersions.data.map((v) => v.id));
  if (!unique(versionIds)) throw Error("Ambiguous version");
  complete(versionIds, included.map((v) => v.id));
  const approvedIds = new Set(included.filter((v) => v.attributes.state === "APPROVED").map((v) => v.id));
  const visible = data.filter((p) => p.attributes.visible);
  const approved = visible.flatMap((p) => {
    const matches = p.relationships.appCustomProductPageVersions.data.filter((v) => approvedIds.has(v.id));
    if (matches.length > 1) throw Error("Ambiguous approved page");
    return matches.length ? [{ id: p.id, name: p.attributes.name, version: matches[0].id }] : [];
  }).sort((a, b) => a.id.localeCompare(b.id));

  const size = 5;
  const batches = Math.max(1, Math.ceil(approved.length / size));
  if (batch > batches) throw Error("Page batch unavailable");
  const results: ProductPage[] = [];
  for (const p of approved.slice((batch - 1) * size, batch * size)) {
    results.push({ name: p.name, locales: await readLocales(key, p.version) });
  }
  return {
    checkedAt: new Date().toISOString(), batch, batches, approved: approved.length,
    hidden: data.length - visible.length, unapproved: visible.length - approved.length,
    pages: results,
  };
}
