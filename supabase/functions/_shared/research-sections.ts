/**
 * The research section vocabulary, for Edge Functions.
 *
 * WHY THIS FILE IS A COPY, AND WHY THAT IS NOT A SECOND INTERPRETATION.
 *
 * The canonical table lives at `src/lib/research/contribution-sections.ts`.
 * This is a copy of it, which is exactly the shape that goes wrong: two
 * hand-kept alias tables drift, and the drift is silent -- prose that is
 * stored and never shown, or an assistant that says there is no research
 * about an asset that has been researched for months.
 *
 * It is a copy because the runtime boundary leaves no alternative. Edge
 * Functions are Deno and are bundled from `supabase/functions/`; no function
 * in this repo imports from `src/`, and the deploy tooling does not reach
 * outside the functions directory. The frontend module is pure TypeScript
 * with no imports, so it is Deno-safe in principle -- the obstacle is the
 * bundler, not the language.
 *
 * So the drift is prevented by a GATE rather than by intention:
 * `supabase/functions/_shared/__tests__/research-sections-agree.test.ts`
 * parses both files and fails if their tables differ in any entry. Change one
 * and the test names the other. That is the only reason this duplication is
 * allowed to exist, and if the gate is ever deleted the duplication stops
 * being defensible.
 *
 * KEEP THIS TABLE BYTE-IDENTICAL IN CONTENT to the canonical one. The
 * comments explaining each alias live there; they are not repeated here so
 * that there is one place to read the reasoning and one place to change it.
 */

export const SLUG_TO_SECTION: Record<string, string[]> = {
  "investment-thesis": ["thesis"],
  "thesis": ["thesis"],
  "where_different": ["where_different", "differentiated_view"],
  "where-different": ["where_different", "differentiated_view"],
  "risks_to_thesis": ["risks_to_thesis", "risks"],
  "risks-to-thesis": ["risks_to_thesis", "risks"],
  "key-risks": ["risks_to_thesis", "risks"],
  "price_targets": ["price_target", "price_targets"],
  "price-targets": ["price_target", "price_targets"],
  "key_catalysts": ["catalysts", "key_catalysts"],
  "catalysts": ["catalysts", "key_catalysts"],
  "bull-case": ["bull_case"],
  "bull_case": ["bull_case"],
  "bear-case": ["bear_case"],
  "bear_case": ["bear_case"],
  "business_model": ["business_model"],
  "business-model": ["business_model"],
  "rating": ["rating"],
  "estimates": ["estimates"],
};

/**
 * Derived, not restated -- the same derivation as the canonical module, so
 * the two halves of THIS file cannot drift from each other either.
 */
const SECTION_READ_KEYS: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {};
  for (const keys of Object.values(SLUG_TO_SECTION)) {
    const canonical = keys[0];
    const known = out[canonical] ?? [canonical];
    for (const k of keys) if (!known.includes(k)) known.push(k);
    out[canonical] = known;
  }
  return out;
})();

/** Every section key this section's prose might be stored under, canonical first. */
export function sectionReadKeys(section: string): string[] {
  return SECTION_READ_KEYS[section] ?? [section];
}

/**
 * The sections ACT AI reads as "the written investment case", expanded to
 * every key each one might be filed under.
 *
 * `valuation` is deliberately absent, exactly as on the Overview: it is a
 * prose restatement of the bull/base/bear ladder, which the assistant already
 * receives as figures. Including it would feed the same numbers twice in two
 * forms. A section is not part of the case merely because it is prose.
 */
export const CASE_SECTIONS = [
  "thesis",
  "business_model",
  "where_different",
  "risks_to_thesis",
  "key_catalysts",
] as const;

/**
 * The flat list to hand to `.in("section", ...)`.
 *
 * Before this existed the three retrieval sites filtered on CASE_SECTIONS
 * alone, so on the 14 staging assets whose research is filed under the older
 * names the assistant retrieved nothing and answered that there was no
 * research. The paragraphs were there the whole time.
 */
export const CASE_SECTION_KEYS: string[] = [
  ...new Set(CASE_SECTIONS.flatMap((s) => sectionReadKeys(s))),
];

/**
 * Resolve contributions to one row per (author, section), canonical key first.
 *
 * This is the same rule the Overview applies, and it is what keeps the
 * assistant from reading an analyst's superseded paragraph beside its
 * replacement, or from merging two analysts who happened to use different
 * names for the same section into a single voice.
 *
 * Ranking is by position in the section's own read-key order, so "canonical
 * beats legacy" is decided by the vocabulary table rather than by recency.
 * An `updated_at` comparison would be wrong here: a legacy row touched later
 * is still the superseded one.
 */
export function resolveContributions<
  T extends { section?: string | null; created_by?: string | null },
>(rows: readonly T[]): T[] {
  const canonicalOf = (section: string): string => {
    for (const keys of Object.values(SLUG_TO_SECTION)) {
      if (keys.includes(section)) return keys[0];
    }
    return section;
  };

  const best = new Map<string, T>();
  for (const row of rows) {
    const section = String(row.section ?? "");
    const canonical = canonicalOf(section);
    /* Keyed by author AND canonical section: two analysts both keep their
       paragraph, and one analyst holding two names keeps the canonical one. */
    const key = `${String(row.created_by ?? "")}|${canonical}`;
    const order = sectionReadKeys(canonical);
    const rank = (r: T) => {
      const i = order.indexOf(String(r.section ?? ""));
      return i === -1 ? order.length : i;
    };
    const held = best.get(key);
    if (!held || rank(row) < rank(held)) best.set(key, row);
  }
  return [...best.values()];
}
