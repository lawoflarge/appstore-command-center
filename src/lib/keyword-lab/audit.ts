import type { Version, Workspace } from "./contract";
import { bytes, issues, languages, latest, markets, plan, relevance, type Copy } from "./engine";

// A single metadata language can serve several storefronts. Keep each country's
// evidence separate so a popular term elsewhere does not drive local changes.
export function audit(w: Workspace, version: Version) {
  const available = new Set(version.listings.map((l) => l.locale));
  const missing = Object.keys(languages).filter((l) => !available.has(l));
  const samples = latest(w.samples);
  const listings = version.listings.map((l) => {
    const stores = markets.filter((m) => m.locales.includes(l.locale));
    const checks = stores.flatMap((m) => {
      const rows = samples.filter((s) => s.country === m.code);
      if (!rows.length) return [];
      const seeds = w.seeds.filter((s) => s.country === m.code);
      const reviews = w.reviews.filter((r) => r.territory === m.territory || r.territory === m.code).map((r) => r.text);
      const { proposal, ranked } = plan(l, seeds, rows, reviews);
      return [{ country: m.code, terms: ranked.length, top: ranked.slice(0, 3), proposal }];
    });
    return {
      locale: l.locale,
      bytes: bytes(l.keywords),
      warnings: issues(l),
      countries: stores.map((m) => m.code),
      checks,
    };
  });
  return { version: version.version, platform: version.platform, state: version.state, listings, missing };
}

export function preview(copy: Copy, context: ReturnType<typeof plan>["ranked"], locale: string) {
  // Only metadata fit can change before a listing is released and remeasured.
  return context.map((row) => ({ term: row.term, before: row.relevance, after: relevance(row.term, copy, locale) }));
}
