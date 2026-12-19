/**
 * Maps a research template field to the contribution section that stores it.
 *
 * The asset page is template-driven: an organisation chooses which fields
 * appear and in what order, and each field's prose lives in
 * `asset_contributions` under a section key. The two vocabularies do not line
 * up — templates use hyphenated slugs, contributions use underscored section
 * names, and several slugs are aliases for one section.
 *
 * Shared rather than duplicated: this mapping used to be private to
 * InvestmentCaseBuilder, so any second reader had to restate it. Both sides
 * pass bare strings, and a wrong-but-valid key is a successful insert — an
 * edit that saves, confirms, and is never displayed again.
 */
export const SLUG_TO_SECTION: Record<string, string[]> = {
  'investment-thesis': ['thesis'],
  'thesis': ['thesis'],
  /*
   * `differentiated_view` is the same field under an older name, and the
   * evidence is in the seeder that wrote it: `seed-brightwater-history.mjs`
   * fills this section from `r.differentiated` and, in the same loop, titles
   * that very string "<SYMBOL> — where we differ from consensus". The data's
   * own author calls it where-we-differ.
   *
   * Reader-only, like `key-risks` below. `where_different` stays first, so
   * every write still lands there and no field accumulates prose under two
   * keys.
   */
  'where_different': ['where_different', 'differentiated_view'],
  'where-different': ['where_different', 'differentiated_view'],
  /* `key-risks` already read `risks` as the older name for this section.
     The other two slugs for the SAME section did not, so whether a reader
     saw the older prose depended on which slug an organisation's template
     happened to use. Same section, same fallback. */
  'risks_to_thesis': ['risks_to_thesis', 'risks'],
  'risks-to-thesis': ['risks_to_thesis', 'risks'],
  'key-risks': ['risks_to_thesis', 'risks'],
  'price_targets': ['price_target', 'price_targets'],
  'price-targets': ['price_target', 'price_targets'],
  'key_catalysts': ['catalysts', 'key_catalysts'],
  'catalysts': ['catalysts', 'key_catalysts'],
  'bull-case': ['bull_case'],
  'bull_case': ['bull_case'],
  'bear-case': ['bear_case'],
  'bear_case': ['bear_case'],
  'business_model': ['business_model'],
  'business-model': ['business_model'],
  'rating': ['rating'],
  'estimates': ['estimates'],
}

/**
 * Every section key a field's prose might be stored under, most likely first.
 *
 * Readers should try these in order. Writers must use the first, so a field
 * with aliases does not accumulate content under two different keys.
 */
export function contributionSectionsForSlug(slug: string): string[] {
  const mapped = SLUG_TO_SECTION[slug]
  if (mapped) return mapped

  // Unmapped fields — custom ones an organisation added — store their prose
  // under the slug itself, normalised to the underscore form contributions use.
  const normalized = slug.replace(/-/g, '_')
  return normalized === slug ? [slug] : [slug, normalized]
}

/** The single key a new contribution for this field must be written under. */
export function writeSectionForSlug(slug: string): string {
  return contributionSectionsForSlug(slug)[0]
}

/**
 * The same aliasing, for readers that hold a SECTION key rather than a
 * template slug.
 *
 * `SLUG_TO_SECTION` is keyed by the template field, so only a template-driven
 * surface could use it. The Overview is not template-driven — it iterates a
 * fixed section vocabulary — and so resolved nothing, which is how 14 of the
 * 22 assets on staging came to read "Nobody has written where we differ" over
 * paragraphs that were sitting in the same query result under the older key.
 *
 * Derived from `SLUG_TO_SECTION` rather than restated beside it. A second
 * hand-maintained copy of an alias table is how the two halves drift, and the
 * drift is silent: prose that is stored, and never shown again.
 *
 * Order is significance, not preference-by-recency: the canonical key first,
 * older names after. A caller resolving one value should take the first key
 * that has content FOR THAT AUTHOR, so one analyst's older prose can never
 * displace another's current prose.
 */
const SECTION_READ_KEYS: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {}
  for (const keys of Object.values(SLUG_TO_SECTION)) {
    const canonical = keys[0]
    const known = out[canonical] ?? [canonical]
    for (const k of keys) if (!known.includes(k)) known.push(k)
    out[canonical] = known
  }
  return out
})()

export function sectionReadKeys(section: string): string[] {
  return SECTION_READ_KEYS[section] ?? [section]
}
