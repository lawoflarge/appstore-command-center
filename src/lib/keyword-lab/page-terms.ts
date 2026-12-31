export type ProductPage = { name: string; locales: { locale: string; keywords: string[] }[] };

// Apple supplies keyword IDs as phrases. Keep case, accents, and word boundaries.
export function pageTerms(pages: ProductPage[], locale: string, keywords: string) {
  const draft = new Set(keywords.split(",").map((k) => k.trim().normalize("NFC")).filter(Boolean));
  return pages.map((p) => {
    const assigned = p.locales.find((l) => l.locale === locale)?.keywords ?? null;
    const missing = assigned?.filter((term) => !draft.has(term.trim().normalize("NFC"))) ?? null;
    return { name: p.name, assigned, missing };
  });
}
