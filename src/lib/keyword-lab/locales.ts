import type { Version, Workspace } from "./contract";
import { bytes, fold, issues, languages, latest, markets, optimize, relevance, score, type Copy } from "./engine";

type Proposal = Copy & { locale: string; term: string };

// Evaluate every supported pair against a single app snapshot. A country
// sample is evidence for its exact query only, even in multilingual stores.
export function localePlan(version: Version, data: Pick<Workspace, "samples" | "seeds">, proposals: Proposal[] = []) {
  const samples = latest(data.samples);
  return Object.keys(languages).map((locale) => {
    const listing = version.listings.find((item) => item.locale === locale);
    const input = proposals.find((item) => item.locale === locale);
    const copy = input ?? listing;
    const term = input?.term;
    const countries = markets.filter((m) => m.locales.includes(locale));
    const relevant = samples.filter((s) => countries.some((m) => m.code === s.country));
    const evidence =
      term && input
        ? relevant
            .filter((s) => fold(s.term) === fold(term))
            .map((s) => {
              const popularity = data.seeds.find(
                (t) => t.country === s.country && fold(t.term) === fold(s.term),
              )?.popularity;
              return {
                country: s.country,
                checkedAt: s.checkedAt,
                rank: s.rank,
                returned: s.returned,
                popularity: popularity ?? null,
                ...score(s, input, locale, popularity),
              };
            })
        : [];
    return {
      locale,
      configured: Boolean(listing),
      countries: countries.map((m) => m.code),
      primary: countries.filter((m) => m.locales[0] === locale).map((m) => m.code),
      sampledCountries: [...new Set(relevant.map((s) => s.country))],
      warnings: copy ? issues(copy) : [],
      keywordBytes: copy ? bytes(copy.keywords) : null,
      proposal: input && {
        term: input.term,
        before: listing ? relevance(input.term, listing, locale) : null,
        after: relevance(input.term, input, locale),
        cleanup: optimize(input, locale),
        evidence,
      },
    };
  });
}
