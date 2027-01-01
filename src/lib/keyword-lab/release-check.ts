import type { Version, Workspace } from "./contract";
import { bytes, latest, markets, relevance, type Copy } from "./engine";
import { searchWording } from "./locales";

const nextStates = new Set([
  "PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW", "WAITING_FOR_REVIEW", "IN_REVIEW",
  "PENDING_DEVELOPER_RELEASE", "PENDING_APPLE_RELEASE", "PROCESSING_FOR_APP_STORE",
]);

const rejectedStates = new Set(["REJECTED", "METADATA_REJECTED"]);
export const isRejectedVersion = (state: string | null) => !!state && rejectedStates.has(state);

export function higherVersion(from: string, to: string) {
  const version = /^\d{1,9}(\.\d{1,9}){0,2}$/;
  if (!version.test(from) || !version.test(to)) return false;
  const a = from.split(".").map(Number), b = to.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const difference = (b[i] ?? 0) - (a[i] ?? 0);
    if (difference) return difference > 0;
  }
  return false;
}

// The Apple reader keeps only the newest version and one live version for the editor.
// Check the full response before reducing it, and guard standalone snapshots too.
export function ambiguousReleases(states: (string | null)[], comparison: "next" | "rejected" = "next") {
  return states.filter((s) => s === "READY_FOR_SALE").length > 1 ||
    states.filter((s) => s && (nextStates.has(s) || (comparison === "rejected" && isRejectedVersion(s)))).length > 1;
}

function verified(version: Version, locale: string) {
  const matches = version.listings.filter((l) => l.locale === locale);
  return version.verifiedLocales?.includes(locale) && matches.length === 1 ? matches[0] : undefined;
}

type Evidence = Pick<Workspace, "versions" | "samples" | "external" | "metadataError">;

function releasePair(data: Evidence, platform: string, comparison: "next" | "rejected") {
  if (data.external || data.metadataError) return null;
  const versions = data.versions.filter((v) => v.platform === platform);
  if (versions.some((v) => v.releaseConflict) || ambiguousReleases(versions.map((v) => v.state), comparison)) return null;
  const live = versions.find((v) => v.state === "READY_FOR_SALE");
  const states = comparison === "rejected" ? rejectedStates : nextStates;
  const staged = versions.find((v) => states.has(v.state));
  if (!live || !staged || live.id === staged.id ||
      !(Date.parse(staged.createdDate ?? "") > Date.parse(live.createdDate ?? ""))) return null;

  if (comparison === "rejected" && !higherVersion(live.version, staged.version)) return null;
  return { live, staged };
}

// Country identifies a storefront. Its rank cannot be credited to one of the
// languages Apple may display there. Group the evidence once per query.
export function releaseCheck(
  data: Evidence,
  platform: string,
  comparison: "next" | "rejected" = "next",
) {
  const pair = releasePair(data, platform, comparison);
  if (!pair) return null;
  const { live, staged } = pair;
  const before = new Set(live.listings.map((l) => l.locale));
  const added = staged.listings.filter((l) => !before.has(l.locale)).map((l) => l.locale);
  const pairs = new Map([...before].flatMap((locale) => {
    const a = verified(live, locale), b = verified(staged, locale);
    return a && b ? [[locale, { a, b }] as const] : [];
  }));
  let ranked = 0;
  const changes = latest(data.samples).flatMap(({ rank, term, country, returned, checkedAt }) => {
    if (rank === null) return [];
    const locales = markets.find((m) => m.code === country)?.locales ?? [];
    if (!locales.some((locale) => pairs.has(locale))) return [];
    ranked++;
    const losses = locales.flatMap((locale) => {
      const pair = pairs.get(locale);
      if (!pair) return [];
      const difference = searchWording(term, locale).loss(pair.a, pair.b);
      return difference ? [{ locale, ...difference, keywordBytes: bytes(pair.b.keywords) }] : [];
    });
    if (!losses.length) return [];
    const alsoVisibleIn = locales.filter((locale) => {
      if (losses.some((l) => l.locale === locale)) return false;
      const copy = verified(staged, locale);
      return copy && searchWording(term, locale).visible(copy);
    });
    return [{ term, country, rank, returned, checkedAt, losses, alsoVisibleIn }];
  }).sort((a, b) => a.rank - b.rank || a.country.localeCompare(b.country) || a.term.localeCompare(b.term));

  return {
    live: live.version, staged: staged.version, state: staged.state, compared: [...pairs.keys()].sort(),
    added: [...new Set(added)].sort(), unavailable: [...before].filter((l) => !pairs.has(l)).sort(), ranked, changes,
  };
}

/** Check both baselines independently. An edit that leaves the next version
 * untouched can still inherit a loss from the public listing. */
export function draftComparison(data: Evidence, platform: string, drafts: (Copy & { locale: string })[]) {
  const versions = data.versions.filter((v) => v.platform === platform);
  if (!drafts.length || versions.some((v) => v.draftConflict) ||
      ambiguousReleases(versions.map((v) => v.state), "rejected")) return null;
  const pair = releasePair(data, platform, "next") ?? releasePair(data, platform, "rejected");
  if (!pair || !higherVersion(pair.live.version, pair.staged.version)) return null;
  const { live, staged } = pair;
  const samples = latest(data.samples);
  const unavailable: string[] = [];
  const locales = drafts.flatMap((draft) => {
    const { locale } = draft;
    const a = verified(live, locale), b = verified(staged, locale);
    if (!a || !b) {
      unavailable.push(locale);
      return [];
    }
    const countries = new Set(markets.filter((m) => m.locales.includes(locale)).map((m) => m.code));
    let ranked = 0;
    const changes = samples.flatMap(({ country, term, rank, returned, checkedAt }) => {
      if (rank === null || !countries.has(country)) return [];
      ranked++;
      const { loss } = searchWording(term, locale);
      const incomingLoss = loss(a, b), vsLive = loss(a, draft), vsIncoming = loss(b, draft);
      if (!incomingLoss && !vsLive && !vsIncoming) return [];
      return [{
        country, term, rank, returned, checkedAt, incomingLoss, vsLive, vsIncoming,
        live: relevance(term, a, locale), incoming: relevance(term, b, locale), proposed: relevance(term, draft, locale),
      }];
    }).sort((a, b) => Number(!!(b.vsLive || b.vsIncoming)) - Number(!!(a.vsLive || a.vsIncoming)) ||
      a.rank - b.rank || a.country.localeCompare(b.country) || a.term.localeCompare(b.term));
    return [{ locale, ranked, changes }];
  });
  return { live: live.version, incoming: staged.version, state: staged.state, unavailable, locales };
}
