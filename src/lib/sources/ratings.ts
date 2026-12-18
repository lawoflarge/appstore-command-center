import { berlinDay } from "@/lib/dates";
import type { RatingPoint } from "@/lib/store/paths";

export async function collectRatings(
  appId: string,
  countries: string[],
  day: string,
): Promise<RatingPoint> {
  const byCountry: RatingPoint["byCountry"] = {};
  let release: RatingPoint["release"];
  for (const c of countries) {
    const url = `https://itunes.apple.com/lookup?id=${appId}&country=${c}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) continue;
    const j = (await res.json()) as {
      results: {
        averageUserRating?: number; userRatingCount?: number;
        trackId?: number; version?: string; currentVersionReleaseDate?: string;
      }[];
    };
    const hit = j.results?.[0];
    if (!hit || (hit.trackId != null && String(hit.trackId) !== appId)) continue;
    // The existing public lookup carries a release timestamp even before the
    // first rating. Storefronts can briefly disagree while a version rolls out.
    const { version, currentVersionReleaseDate: stamp } = hit;
    if (String(hit.trackId) === appId && typeof version === "string" && /^\d+(?:\.\d+){0,2}$/.test(version)
        && typeof stamp === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(stamp)) {
      const instant = new Date(stamp);
      if (Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === stamp.slice(0, 10)) {
        const date = berlinDay(instant);
        if (date <= day && (!release || date > release.date)) release = { version, date };
      }
    }
    if (!hit.userRatingCount) continue;
    byCountry[c] = {
      avg: Number(hit.averageUserRating ?? 0),
      count: Number(hit.userRatingCount ?? 0),
    };
  }
  let count = 0,
    weighted = 0;
  for (const v of Object.values(byCountry)) {
    count += v.count;
    weighted += v.avg * v.count;
  }
  return { day, byCountry, count, avg: count ? weighted / count : 0, ...(release && { release }) };
}
