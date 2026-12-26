import { berlinDay } from "@/lib/dates";
import type { RatingPoint } from "@/lib/store/paths";

export async function collectRatings(
  appId: string,
  countries: string[],
  day: string,
): Promise<RatingPoint> {
  const byCountry: RatingPoint["byCountry"] = {};
  let releaseUTC: string | undefined;
  let latestInstant = -Infinity;
  let fallback: RatingPoint["release"];
  let fallbackInstant = -Infinity;
  let release: RatingPoint["release"];
  for (const c of countries) {
    const url = `https://itunes.apple.com/lookup?id=${appId}&country=${c}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) continue;
    const j = (await res.json()) as {
      results: {
        averageUserRating?: number; userRatingCount?: number;
        kind?: string; trackId?: number; version?: string; currentVersionReleaseDate?: string;
      }[];
    };
    const hit = j?.results?.[0];
    if (!hit || !Number.isSafeInteger(hit.trackId) || String(hit.trackId) !== appId) continue;
    // The existing public lookup carries a release timestamp even before the
    // first rating. Storefronts can briefly disagree while a version rolls out.
    const { version, currentVersionReleaseDate: stamp } = hit;
    if (typeof version === "string" && /^\d+(?:\.\d+){0,2}$/.test(version)
        && typeof stamp === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(stamp)) {
      const instant = new Date(stamp);
      if (Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === stamp.slice(0, 10)) {
        const date = berlinDay(instant);
        if (date <= day && instant.getTime() > fallbackInstant) {
          fallbackInstant = instant.getTime();
          fallback = { version, date };
        }
        if (hit.kind === "software" && date <= day && instant.getTime() > latestInstant) {
          latestInstant = instant.getTime();
          release = { version, date };
          releaseUTC = stamp.slice(0, 10);
        }
      }
    }
    const { userRatingCount: count, averageUserRating: avg } = hit;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) continue;
    if (count === 0) {
      // The numeric placeholder carries no weight. An absent country remains unknown.
      if (avg == null || avg === 0) byCountry[c] = { count, avg: 0 };
    } else if (typeof avg === "number" && avg >= 1 && avg <= 5) {
      byCountry[c] = { count, avg };
    }
  }
  let count = 0,
    weighted = 0;
  for (const v of Object.values(byCountry)) {
    count += v.count;
    weighted += v.avg * v.count;
  }
  return { day, byCountry, count, avg: count ? weighted / count : 0, ...(release ? { release, releaseUTC } : fallback && { release: fallback }) };
}
