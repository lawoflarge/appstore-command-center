import { z } from "zod";
import { env } from "@/env";
import { ascKeyFromEnv } from "@/lib/asc/jwt";
import { ascGetAllPages } from "@/lib/asc/client";
import { catalog, result, summarize, type Catalog } from "./catalog";
import { fold, type Listing, type Sample } from "./engine";
import { ambiguousReleases, higherVersion, isRejectedVersion } from "./release-check";

type Resource = { id: string; attributes: Record<string, string | null> };

const created = (row: Resource) => Date.parse(row.attributes.createdDate ?? "");

// Older builds still available to existing users may all be READY_FOR_SALE.
// Only disambiguate if both the creation instant and numeric version agree.
function olderRelease(row: Resource, newest: Resource) {
  if (!(created(row) < created(newest))) return false;
  const from = row.attributes.versionString ?? "", to = newest.attributes.versionString ?? "";
  return higherVersion(from, to);
}

export async function metadata(id: string) {
  const key = ascKeyFromEnv(env());
  const get = (path: string): Promise<Resource[]> => ascGetAllPages(key, "/v1/" + path);
  const [versions, infos] = await Promise.all([
    get(`apps/${id}/appStoreVersions?limit=50`),
    get(`apps/${id}/appInfos?limit=50`),
  ]);
  const platforms = [...new Set(versions.map((v) => v.attributes.platform))];
  const current = platforms.flatMap((platform) => {
    const rows = versions
      .filter((v) => v.attributes.platform === platform)
      .sort((a, b) => (created(b) || 0) - (created(a) || 0));
    const live = rows.find((v) => v.attributes.appStoreState === "READY_FOR_SALE");
    const candidates = rows.filter((v) =>
      v.attributes.appStoreState !== "READY_FOR_SALE" || !live || !olderRelease(v, live),
    );
    // Only the newest version and one public version survive below. Keep
    // conflicting rejected or in-flight rows from disappearing in that reduction.
    const rejected = isRejectedVersion(rows[0].attributes.appStoreState);
    const states = candidates.map((v) => v.attributes.appStoreState);
    const releaseConflict = ambiguousReleases(states, rejected ? "rejected" : "next");
    // Drafts can compare against either type. Check for both before reducing the response.
    const draftConflict = ambiguousReleases(states, "rejected");
    return [...new Set([rows[0], ...(live ? [live] : [])])].map((v) => ({ v, releaseConflict, draftConflict }));
  });
  const infoCache = new Map<string, Promise<Resource[]>>();
  return Promise.all(
    current.map(async ({ v, releaseConflict, draftConflict }) => {
      const state = v.attributes.appStoreState ?? "UNKNOWN";
      const exact = infos.filter((i) => i.attributes.appStoreState === state);
      const info =
        exact[0] ??
        (state === "READY_FOR_SALE" ? undefined : infos.find((i) => i.attributes.appStoreState !== "READY_FOR_SALE")) ??
        (infos.length === 1 ? infos[0] : undefined);
      if (info && !infoCache.has(info.id))
        infoCache.set(info.id, get(`appInfos/${info.id}/appInfoLocalizations?limit=50`));
      const [loc, names] = await Promise.all([
        get(`appStoreVersions/${v.id}/appStoreVersionLocalizations?limit=50`),
        info ? infoCache.get(info.id)! : Promise.resolve([] as Resource[]),
      ]);
      const verifiedLocales: string[] = [];
      const listings: Listing[] = loc.map(({ attributes: l }) => {
        const matched = names.filter((n) => n.attributes.locale === l.locale);
        const n = matched[0]?.attributes;
        // A fallback name can still help the editor, but it cannot prove a change between releases.
        if (exact.length === 1 && matched.length === 1 && l.locale && n?.name?.trim() &&
            n.subtitle !== undefined && l.keywords?.trim()) verifiedLocales.push(l.locale);
        return {
          locale: l.locale!,
          name: n?.name ?? "",
          subtitle: n?.subtitle ?? "",
          keywords: l.keywords ?? "",
          description: l.description ?? "",
        };
      });
      return {
        id: v.id,
        platform: v.attributes.platform ?? "",
        version: v.attributes.versionString ?? "",
        createdDate: v.attributes.createdDate ?? undefined,
        verifiedLocales,
        releaseConflict,
        draftConflict,
        state,
        listings,
      };
    }),
  );
}

const cache = new Map<string, Catalog>();
let available = 0;

export async function search(id: string, country: string, term: string, mac = false): Promise<Sample> {
  const q = new URLSearchParams({ term: fold(term), country, entity: mac ? "macSoftware" : "software", limit: "200" });
  const k = q.toString();
  let hit = cache.get(k);
  if (!hit || Date.now() - Date.parse(hit.checkedAt) > 3600000) {
    // Per-process spacing also covers multiple open tabs. Never queue a large crawl.
    const wait = Math.max(0, available - Date.now());
    if (wait > 7000) throw Error("Busy");
    available = Date.now() + wait + 3300;
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    const res = await fetch("https://itunes.apple.com/search?" + q, {
      signal: AbortSignal.timeout(10000),
      cache: "no-store",
      redirect: "error",
    });
    if (!res.ok) {
      if (res.status === 429) available = Date.now() + 60000;
      throw Error("Catalog unavailable");
    }
    const data = catalog.parse(await res.json());
    hit = { ...data, checkedAt: new Date().toISOString() };
    if (cache.size >= 100) cache.delete(cache.keys().next().value!);
    cache.set(k, hit);
  }
  return summarize(hit, id, country, term);
}

export async function lookup(id: string, country: string, locale: string, mac: boolean) {
  const q = new URLSearchParams({ id, country, entity: mac ? "macSoftware" : "software" });
  const res = await fetch("https://itunes.apple.com/lookup?" + q, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    cache: "no-store",
  });
  if (!res.ok) throw Error("App unavailable");
  const parsed = z
    .object({ results: z.array(result.extend({ description: z.string().optional(), kind: z.string() })) })
    .parse(await res.json());
  const app = parsed.results.find((r) => String(r.trackId) === id && r.kind === (mac ? "mac-software" : "software"));
  if (!app) throw Error("No matching app");
  return {
    name: app.trackName,
    version: {
      id,
      platform: mac ? "MAC_OS" : "IOS",
      version: app.version ?? "",
      state: "PUBLIC_CATALOG",
      listings: [{ locale, name: app.trackName, subtitle: "", keywords: "", description: app.description ?? "" }],
    },
  };
}
