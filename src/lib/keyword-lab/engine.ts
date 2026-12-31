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

const segmenters = new Map<string, Intl.Segmenter>();
export function segments(text: string, locale: string) {
  const seg = segmenters.get(locale) ?? new Intl.Segmenter(locale, { granularity: "word" });
  segmenters.set(locale, seg);
  return Array.from(seg.segment(fold(text)));
}

export function tokens(text: string, locale: string) {
  return segments(text, locale)
    .filter((s) => s.isWordLike)
    .map((s) => s.segment);
}

// Keep field boundaries. A name ending in "cut" and a subtitle starting
// with "list" do not display the phrase "cut list" in either field.
export function containsPhrase(field: string, words: string[], locale: string, contiguous = false) {
  if (!words.length) return false;
  const parts = contiguous ? segments(field, locale).map((s) => s.segment) : tokens(field, locale);
  return parts.some((_, i) => words.every((word, j) => parts[i + j] === word));
}

export function optimize(copy: Copy, locale: string, candidates: string[] = []) {
  const occupied = new Set(tokens(copy.name + " " + copy.subtitle, locale));
  const kept: string[] = [],
    removed: string[] = [],
    added: string[] = [],
    overflow: string[] = [];
  const original = split(copy.keywords);
  const seen = new Set<string>();
  for (const [i, term] of [...original, ...candidates].entries()) {
    const words = tokens(term, locale);
    const extra = i >= original.length;
    // Segmenters can split a single written compound into several words.
    // Preserve a distinct original such as 脈拍計 even if 脈拍 and 計 occur separately.
    const compound = !extra && words.length > 1 && /^[\p{L}\p{M}\p{N}]+$/u.test(term);
    const covered = compound
      ? [copy.name, copy.subtitle, ...kept].some((field) => containsPhrase(field, words, locale, true))
      : words.every((w) => occupied.has(w));
    if (!words.length || seen.has(fold(term)) || covered) {
      if (!extra) removed.push(term);
      continue;
    }
    if (bytes([...kept, term].join(",")) > 100) {
      overflow.push(term);
      continue;
    }
    seen.add(fold(term));
    kept.push(term);
    for (const word of words) occupied.add(word);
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
  const covered = new Set(tokens([listing.name, listing.subtitle, listing.keywords].join(" "), locale));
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

export function relevance(term: string, copy: Copy, locale: string) {
  const words = tokens(term, locale);
  const own = new Set(tokens([copy.name, copy.subtitle, copy.keywords].join(" "), locale));
  return words.length ? Math.round((100 * words.filter((w) => own.has(w)).length) / words.length) : 0;
}

export function score(sample: Sample, copy: Copy, locale: string, popularity?: number) {
  const match = relevance(sample.term, copy, locale);
  const words = tokens(sample.term, locale);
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

export function latest(samples: Sample[]): Sample[] {
  const byKey = new Map<string, Sample>();
  for (const s of samples) {
    if ((byKey.get(key(s))?.checkedAt ?? "") < s.checkedAt) byKey.set(key(s), s);
  }
  return [...byKey.values()];
}
