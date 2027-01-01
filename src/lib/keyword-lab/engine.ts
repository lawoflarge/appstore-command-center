import { z } from "zod";
import { berlinDay } from "@/lib/dates";
import type { KeywordRank } from "@/lib/store/paths";
import languages from "./languages.json";
import markets from "./markets.json";

export { languages, markets };
export type Copy = { name: string; subtitle: string; keywords: string };
export type Listing = Copy & { locale: string; description: string };
export type Rival = {
  id: string;
  name: string;
  ratings: number | null;
  stars: number | null;
  genre: string;
  version: string;
  updated: string;
  price: string;
};
export type Sample = KeywordRank & {
  checkedAt: string;
  returned: number;
  top: Rival[];
};
export type Seed = { term: string; popularity?: number };
export const blank = { name: "", subtitle: "", keywords: "" };
export const bytes = (s: string) => new TextEncoder().encode(s).length;
export const fold = (s: string) => s.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
export const split = (s: string) =>
  s
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
export const key = (s: Pick<KeywordRank, "country" | "term">) => s.country.toUpperCase() + "|" + fold(s.term);

// Ignore direction marks for comparison only. Keep the original query keys
// and use the exact submitted text when counting the keyword byte budget.
const wordText = (text: string) => fold(text.replace(/[\u061c\u200e\u200f]/g, ""));
const segmenters = new Map<string, Intl.Segmenter>();
export function segments(text: string, locale: string) {
  const seg = segmenters.get(locale) ?? new Intl.Segmenter(locale, { granularity: "word" });
  segmenters.set(locale, seg);
  return Array.from(seg.segment(wordText(text)));
}

// Keep symbol suffixes and word boundaries within each written compound.
// For example, 脈拍 計 測定 splits a word in the query 脈拍計 測定.
export type Piece = { word: string; joined: boolean };

export function pieces(value: string, locale: string) {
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

export function tokens(text: string, locale: string) {
  return pieces(text, locale).map((p) => p.word);
}

function copyWords(copy: Copy, locale: string) {
  // A comma between numeric keywords can otherwise be read as part of one number.
  return new Set(tokens([copy.name, copy.subtitle, ...split(copy.keywords)].join(" "), locale));
}

export function wordRuns(words: Piece[]) {
  const runs: Piece[][] = [];
  for (const piece of words) {
    if (!piece.joined) runs.push([]);
    runs[runs.length - 1].push(piece);
  }
  return runs;
}

export function contains(parts: Piece[], query: Piece[]) {
  return query.length > 0 && parts.some((_, i) => query.every(({ word, joined }, j) =>
    parts[i + j]?.word === word && (!joined || parts[i + j].joined),
  ));
}

// Keep field boundaries. A name ending in "cut" and a subtitle starting
// with "list" do not display the phrase "cut list" in either field.
export function containsPhrase(field: string, words: string[] | Piece[], locale: string, contiguous = false) {
  const query = words.map((word, i) => typeof word === "string" ? { word, joined: contiguous && i > 0 } : word);
  return contains(pieces(field, locale), query);
}

export function optimize(copy: Copy, locale: string, candidates: string[] = []) {
  const fields = [pieces(copy.name, locale), pieces(copy.subtitle, locale)];
  const kept: string[] = [],
    removed: string[] = [],
    added: string[] = [],
    overflow: string[] = [];
  const original = split(copy.keywords);
  for (const [i, term] of [...original, ...candidates].entries()) {
    const words = pieces(term, locale);
    const extra = i >= original.length;
    // Separate words can occur in different fields. Each joined spelling
    // must survive intact in a single field, including within a longer query.
    if (wordRuns(words).every((run) => fields.some((field) => contains(field, run)))) {
      if (!extra) removed.push(term);
      continue;
    }
    if (bytes([...kept, term].join(",")) > 100) {
      overflow.push(term);
      continue;
    }
    kept.push(term);
    fields.push(words);
    if (extra) added.push(term);
  }
  return { keywords: kept.join(","), removed, added, overflow };
}

export function issues(copy: Copy) {
  const warnings: string[] = [];
  if (Array.from(copy.name.trim()).length < 2 || Array.from(copy.name).length > 30)
    warnings.push("Use 2–30 characters for the name.");
  if (Array.from(copy.subtitle).length > 30) warnings.push("Shorten the subtitle to 30 characters.");
  if (!split(copy.keywords).length || bytes(copy.keywords) > 100) warnings.push("Use 1–100 UTF-8 bytes for keywords.");
  if (split(copy.keywords).join(",") !== copy.keywords) warnings.push("Use commas without extra spaces.");
  return warnings;
}

// Exclude standalone connective words and generic store boilerplate. This
// filters mined suggestions only, never the owner's existing keyword field.
const noise = new Set(
  (
    "app apps free best pro for this that with the and your from more you all are it its by new can has not but an to in my into or at of on as be is so no us our only how every easy now just use out if get " +
    "der die das und ein eine mit von für dem den im zu aus auf sich ohne für dein deine les des une et dans avec sur pour par du le la en un de au aux " +
    "los las el para con del por que una al tus sin mais do da em com dos das seu sua per il gli dei della che delle een van het voor met op aan " +
    "для как все без это на по из от или не の に は が を と で です ます 应用 软件 앱"
  ).split(" "),
);

// Generate only contiguous phrases from real copy. Keep competitor-only wording
// out of automatic proposals. Phrase occurrence is evidence of usage, not volume.
export function ideas(listing: Listing, samples: Sample[], reviews: string[], locale: string) {
  const sources = new Map<string, Set<string>>();
  const covered = copyWords(listing, locale);
  const add = (phrase: string, from: string) => {
    const term = fold(phrase);
    if (noise.has(term) || !term || term.length > 80 || /^\d+$/.test(term)) return;
    if (!sources.has(term)) sources.set(term, new Set());
    sources.get(term)!.add(from);
  };
  const phrases = (text: string, from: string) => {
    const join = /^(zh|ja|th)/.test(locale) ? "" : " ";
    for (const sentence of text.split(/[.!?:,，。！？、\n|•–—]/)) {
      const w = tokens(sentence, locale);
      for (let i = 0; i < w.length; i++) {
        if (noise.has(w[i])) continue;
        if (w[i].length > 1) add(w[i], from);
        if (i + 1 < w.length && !noise.has(w[i + 1]) && (join === "" || (w[i].length > 2 && w[i + 1].length > 2)))
          add(w.slice(i, i + 2).join(join), from);
      }
    }
  };
  split(listing.keywords).forEach((t) => add(t, "Keywords"));
  phrases(listing.name, "Title");
  phrases(listing.subtitle, "Subtitle");
  phrases(listing.description.slice(0, 1600), "Description");
  reviews.slice(0, 25).forEach((r, i) => phrases(r.slice(0, 240), "Review " + (i + 1)));
  for (const s of samples) for (const [i, r] of s.top.entries()) if (i + 1 !== s.rank) phrases(r.name, "Rival " + r.id);
  return [...sources]
    .map(([term, from]) => {
      const refs = [...from],
        rivals = refs.filter((t) => t.startsWith("Rival")).length;
      const reviewCount = refs.filter((t) => t.startsWith("Review")).length;
      const own = refs.filter((t) => !t.startsWith("Rival") && !t.startsWith("Review"));
      const gap = tokens(term, locale).some((t) => !covered.has(t));
      return {
        term,
        gap,
        rivals,
        reviewCount,
        own,
        weight: Math.min(5, rivals) + Math.min(3, reviewCount) + own.length * 2,
      };
    })
    .filter((r) => r.own.length || r.rivals >= 2 || r.reviewCount >= 2)
    .sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term, locale));
}

// Explain the selected search only. Keep the hidden keyword entries separate
// when checking sequences and never infer fields a public comparison lacks.
export function wordOrigins(term: string, copy: Copy, locale: string, titleOnly = false) {
  const checked: (keyof Copy)[] = titleOnly ? ["name"] : ["name", "subtitle", "keywords"];
  const fields = checked.flatMap((field) => {
    const values = field === "keywords" ? split(copy[field]) : [copy[field]];
    return values.map((value) => ({ field, parts: pieces(value, locale), value }));
  });
  const query = pieces(term, locale);
  const sequence = checked.filter((key) => fields.some(({ field, parts }) => field === key && contains(parts, query)));
  const variants = fields.flatMap(({ field, value }) =>
    [...new Set(wordText(value).split(/[^\p{L}\p{M}\p{N}+#%_\u2010-]+/u))]
      .filter((text) => /^[a-z0-9]+(?:[-\u2010][a-z0-9]+)+$/.test(text))
      .map((text) => ({ field, text })),
  );
  const words = query.map(({ word }) => ({
    word,
    fields: checked.filter((key) => fields.some(({ field, parts }) => field === key && parts.some((p) => p.word === word))),
    variants: variants.filter(({ text }) => text.replace(/[-\u2010]/g, "") === word),
  }));
  return { checked, sequence, words, matched: words.filter((w) => w.fields.length).length, total: words.length };
}

export function relevance(term: string, copy: Copy, locale: string) {
  const words = tokens(term, locale);
  const own = copyWords(copy, locale);
  return words.length ? Math.round((100 * words.filter((w) => own.has(w)).length) / words.length) : 0;
}

export function score(sample: Sample, copy: Copy, locale: string, popularity?: number) {
  const match = relevance(sample.term, copy, locale);
  const words = pieces(sample.term, locale);
  // Difficulty is market-wide. Keep the same top ten for every app.
  const rivals = sample.top;
  const exact = rivals.filter((r) => containsPhrase(r.name, words, locale)).length;
  const counts = rivals.flatMap((r) => (r.ratings === null ? [] : [r.ratings])).sort((a, b) => a - b);
  const mid = Math.floor(counts.length / 2);
  const median = counts.length ? (counts[mid] + counts[Math.floor((counts.length - 1) / 2)]) / 2 : null;
  const difficulty =
    median === null ? null : Math.round((50 * exact) / rivals.length + 50 * Math.min(1, Math.log10(median + 1) / 5));
  const confidence = counts.length === 10 ? "High" : counts.length >= 5 ? "Medium" : "Low";
  const position =
    sample.rank === null ? 0 : Math.min(100, Math.round(100 * Math.sqrt(10 / Math.max(10, sample.rank))));
  const chance = difficulty === null ? null : Math.round((100 - difficulty) * 0.4 + position * 0.35 + match * 0.25);
  // Effectiveness index, not a probability. A demand observation replaces the
  // neutral midpoint. Require some fit or observed rank even in weak markets.
  const demand = popularity === undefined ? 0.5 : (popularity - 1) / 4;
  const priority =
    chance === null || !words.length
      ? null
      : Math.round(chance * (0.6 + (0.4 * Math.max(match, position)) / 100) * (0.7 + 0.3 * demand));
  // This is the complement of the title component already used in difficulty.
  // Expose it separately without weighting it twice in the priority estimate.
  const titleRarity = words.length && rivals.length ? Math.round((100 * (rivals.length - exact)) / rivals.length) : null;
  return { relevance: match, exact, titleRarity, titleCount: rivals.length, median, difficulty, priority, chance, confidence };
}
export function plan(listing: Listing, seeds: Seed[], samples: Sample[], reviews: string[]) {
  const { locale } = listing;
  const ranked = samples
    .map((s) => ({
      term: s.term,
      ...score(s, listing, locale, seeds.find((t) => fold(t.term) === fold(s.term))?.popularity),
    }))
    .sort((a, b) => (b.priority ?? -1) - (a.priority ?? -1));
  const suggestions = ideas(listing, samples, reviews, locale);
  const measured = new Map<string, number>();
  for (const row of ranked) {
    if (row.priority === null || row.confidence === "Low") continue;
    for (const word of tokens(row.term, locale)) if (!measured.has(word)) measured.set(word, row.priority);
  }
  const terms = suggestions
    .filter(
      (i) =>
        i.gap &&
        i.own.includes("Description") &&
        tokens(i.term, locale).length === 1 &&
        (i.rivals >= 2 || i.reviewCount >= 2) &&
        measured.has(i.term),
    )
    .sort((a, b) => (measured.get(b.term) ?? 0) - (measured.get(a.term) ?? 0))
    .map((i) => i.term);
  return { ranked, suggestions, candidates: terms, proposal: optimize(listing, locale, terms) };
}

export function csv(rows: (string | number | null)[][]) {
  return rows
    .map((row) =>
      row
        .map((v) => {
          const s = String(v ?? "");
          const numeric = typeof v === "number" && Number.isFinite(v);
          const prefix = !numeric && /^[\s\uFEFF]*[=+@-]/.test(s.normalize("NFKC")) ? "'" : "";
          return '"' + prefix + s.replace(/"/g, '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}

const instant = z.iso.datetime({ offset: true });

// An invalid time cannot displace a measured history point. For current
// evidence it makes the entire day ambiguous, even if another check was timed.
export function sampleOrder({ checkedAt, day }: KeywordRank, untimed: "first" | "last") {
  const parsed = instant.safeParse(checkedAt);
  const at = parsed.success ? Date.parse(parsed.data) : NaN;
  if (Number.isFinite(at) && berlinDay(new Date(at)) === day) return at;
  return untimed === "last" ? Infinity : -Infinity;
}

export function latest(samples: Sample[]): Sample[] {
  const byKey = new Map<string, { sample: Sample; at: number; conflict: boolean }>();
  for (const sample of samples) {
    const id = key(sample), prev = byKey.get(id), at = sampleOrder(sample, "last");
    if (!prev || sample.day > prev.sample.day || (sample.day === prev.sample.day && at > prev.at)) {
      byKey.set(id, { sample, at, conflict: false });
    } else if (sample.day === prev.sample.day && at === prev.at &&
        (sample.rank !== prev.sample.rank || sample.returned !== prev.sample.returned)) {
      prev.conflict = true;
    }
  }
  // Validate only after selecting the newest check. An invalid observation
  // must never promote an older rank. Empty and unranked results are valid.
  return [...byKey.values()].filter(({ sample: { rank, returned }, at, conflict }) =>
    !conflict && Number.isFinite(at) &&
    Number.isInteger(returned) && returned >= 0 && returned <= 200 &&
    (rank === null || (Number.isInteger(rank) && rank >= 1 && rank <= returned)),
  ).map(({ sample }) => sample);
}
