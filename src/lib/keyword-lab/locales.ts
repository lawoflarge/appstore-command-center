import type { Version, Workspace } from "./contract";
import {
  bytes, fold, issues, languages, latest, markets, optimize, relevance, score, segments, split,
  type Copy, type Listing,
} from "./engine";

type Proposal = Copy & { locale: string; term: string; alternatives?: string[] };

// Keep symbol suffixes and word boundaries within each written compound.
// For example, 脈拍 計 測定 splits a word in the query 脈拍計 測定.
type Piece = { word: string; joined: boolean };

function pieces(value: string, locale: string) {
  const words: Piece[] = [];
  let attached = false;
  for (const { segment, isWordLike } of segments(value, locale)) {
    if (isWordLike) {
      words.push({ word: segment, joined: attached });
      attached = true;
    } else if (attached && /^[+#%]+$/.test(segment)) {
      words[words.length - 1].word += segment;
    } else {
      attached = false;
    }
  }
  return words;
}

function contains(parts: Piece[], query: Piece[]) {
  return query.length > 0 && parts.some((_, i) => query.every(({ word, joined }, j) =>
    parts[i + j]?.word === word && (!joined || parts[i + j].joined),
  ));
}

export function searchWording(term: string, locale: string) {
  const words = pieces(term, locale);
  const runs: Piece[][] = [];
  for (const piece of words) {
    if (!piece.joined) runs.push([]);
    runs[runs.length - 1].push(piece);
  }
  const compounds = runs.filter((run) => run.length > 1);
  const visible = (copy: Copy) => (["name", "subtitle"] as const)
    .find((field) => contains(pieces(copy[field], locale), words));
  const read = (copy: Copy) => {
    const fields = [copy.name, copy.subtitle, ...split(copy.keywords)].map((s) => pieces(s, locale));
    const present = new Set(fields.flat().map((p) => p.word));
    return { present, written: (run: Piece[]) => fields.some((field) => contains(field, run)) };
  };
  function loss(before: Copy, after: Copy) {
    const old = read(before), current = read(after);
    const missing = [...new Set(words.map((p) => p.word).filter((w) => old.present.has(w) && !current.present.has(w)))];
    const lostFrom = visible(after) ? undefined : visible(before);
    const lostCompound = !missing.length && !lostFrom && compounds.some((run) => old.written(run) && !current.written(run));
    return missing.length || lostFrom || lostCompound ? { missing, lostFrom, lostCompound } : null;
  }
  return { visible, loss };
}

// A ranked country is evidence for the query. It does not identify which
// display language or word caused the result.
export function rankedChanges(listing: Listing, draft: Copy, samples: Workspace["samples"]) {
  const { locale } = listing;
  const countries = new Set(markets.filter((m) => m.locales.includes(locale)).map((m) => m.code));
  return latest(samples)
    .flatMap(({ term, country, rank, checkedAt }) => {
      if (rank == null || !countries.has(country)) return [];
      const loss = searchWording(term, locale).loss(listing, draft);
      if (!loss) return [];
      const before = relevance(term, listing, locale);
      const after = relevance(term, draft, locale);
      return [{ country, term, rank, before, after, checkedAt, ...loss }];
    })
    .sort((a, b) => a.rank - b.rank || a.country.localeCompare(b.country) || a.term.localeCompare(b.term));
}

// Evaluate every supported pair against a single app snapshot. A country
// sample is evidence for its exact query only, even in multilingual stores.
export function localePlan(version: Version, data: Pick<Workspace, "samples" | "seeds">, proposals: Proposal[] = []) {
  const samples = latest(data.samples);
  return Object.keys(languages).map((locale) => {
    const listing = version.listings.find((item) => item.locale === locale);
    const input = proposals.find((item) => item.locale === locale);
    const copy = input ?? listing;
    const countries = markets.filter((m) => m.locales.includes(locale));
    const relevant = samples.filter((s) => countries.some((m) => m.code === s.country));
    const changes = listing && input ? rankedChanges(listing, input, relevant) : [];
    const evaluate = (term: string, draft: Copy) => ({
      term,
      before: listing ? relevance(term, listing, locale) : null,
      after: relevance(term, draft, locale),
      evidence: relevant
        .filter((s) => fold(s.term) === fold(term))
        .map((s) => {
          const popularity = data.seeds.find((t) => t.country === s.country && fold(t.term) === fold(s.term))?.popularity;
          return {
            country: s.country,
            checkedAt: s.checkedAt,
            rank: s.rank,
            returned: s.returned,
            result: s.returned === 0 ? "empty" : s.rank == null ? "outside_sample" : "ranked",
            popularity: popularity ?? null,
            ...score(s, draft, locale, popularity),
          };
        }),
    });
    return {
      locale,
      configured: Boolean(listing),
      countries: countries.map((m) => m.code),
      primary: countries.filter((m) => m.locales[0] === locale).map((m) => m.code),
      sampledCountries: [...new Set(relevant.map((s) => s.country))],
      warnings: copy ? issues(copy) : [],
      keywordBytes: copy ? bytes(copy.keywords) : null,
      proposal: input && {
        ...evaluate(input.term, input),
        alternatives: (input.alternatives ?? []).map((query) => evaluate(query, input)),
        reducedCoverage: changes.filter((r) => r.after < r.before),
        lostPhrases: changes.filter((r) => r.lostFrom),
        otherLosses: changes.filter((r) => r.after >= r.before && !r.lostFrom),
        cleanup: optimize(input, locale),
      },
    };
  });
}
