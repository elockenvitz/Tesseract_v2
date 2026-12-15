/**
 * What to offer a user whose search found nothing, and what may be registered.
 *
 * ── The failure ──────────────────────────────────────────────────────────
 *
 * Typing `ANT` into the Trade Idea asset field renders nothing at all: no
 * row, no "not found", no way forward. That field is the only way to set
 * `asset_id`, so a security Tesseract never seeded cannot be researched. ANT
 * is Anthropic, PBC Class A, Nasdaq, 2026-11-19 -- a real listing, absent
 * from both the production and the staging universe.
 *
 * ── Why the validation lives here as well as in the database ─────────────
 *
 * `register_research_subject` validates everything this file validates; the
 * database is the boundary and this is not it. The duplication buys two
 * things: a typed refusal before a round trip, and the ability to decide
 * whether to offer registration AT ALL for what the user typed. Offering
 * "register 'why is amazon down'" as a ticker would be worse than offering
 * nothing.
 *
 * The rules are the same rules, and
 * `__tests__/subject-input.test.ts` reads the migration and asserts the
 * pattern here is the pattern there, so the two cannot drift into a UI that
 * promises a registration the server then refuses.
 */

/** The ticker shape `register_research_subject` accepts. Keep in step. */
export const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,19}$/

/** The `asset_type` values the live CHECK on `assets.asset_type` allows. */
export const ASSET_TYPES = [
  'stock', 'etf', 'mutual_fund', 'crypto', 'forex', 'commodity',
  'index', 'bond', 'warrant', 'preferred', 'unknown',
] as const

export type AssetType = (typeof ASSET_TYPES)[number]

export type SubjectRefusal =
  | 'symbol_required'
  | 'symbol_invalid'
  | 'company_name_invalid'
  | 'currency_invalid'
  | 'mic_invalid'

export interface SubjectDraft {
  symbol: string
  companyName: string
  exchange?: string | null
  assetType?: AssetType | null
  currency?: string | null
  mic?: string | null
  isin?: string | null
  /** Only a provider's own name, and only when a provider answered. */
  identitySource?: string | null
}

export type SubjectCheck =
  | { ok: true; draft: SubjectDraft }
  | { ok: false; reason: SubjectRefusal }

/**
 * Normalise and check a draft the way the function will.
 *
 * Returns the NORMALISED draft on success, so the caller sends the server
 * exactly what it validated rather than the raw input -- otherwise a trailing
 * space passes here and the uppercased form is what gets stored.
 */
export function checkSubjectDraft(input: {
  symbol?: string | null
  companyName?: string | null
  exchange?: string | null
  assetType?: string | null
  currency?: string | null
  mic?: string | null
  isin?: string | null
  identitySource?: string | null
}): SubjectCheck {
  const symbol = (input.symbol ?? '').trim().toUpperCase()
  if (!symbol) return { ok: false, reason: 'symbol_required' }
  if (!SYMBOL_PATTERN.test(symbol)) return { ok: false, reason: 'symbol_invalid' }

  const companyName = (input.companyName ?? '').trim()
  if (companyName.length < 2 || companyName.length > 200) {
    return { ok: false, reason: 'company_name_invalid' }
  }

  const currency = (input.currency ?? '').trim().toUpperCase() || null
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) {
    return { ok: false, reason: 'currency_invalid' }
  }

  const mic = (input.mic ?? '').trim().toUpperCase() || null
  if (mic !== null && !/^[A-Z0-9]{4}$/.test(mic)) {
    return { ok: false, reason: 'mic_invalid' }
  }

  const rawType = (input.assetType ?? '').trim().toLowerCase()
  const assetType = (ASSET_TYPES as readonly string[]).includes(rawType)
    ? (rawType as AssetType)
    : null

  return {
    ok: true,
    draft: {
      symbol,
      companyName,
      exchange: (input.exchange ?? '').trim() || null,
      assetType,
      currency,
      mic,
      isin: (input.isin ?? '').trim().toUpperCase() || null,
      identitySource: (input.identitySource ?? '').trim().toLowerCase() || null,
    },
  }
}

/** A one-line reason a person can read. No em dashes: app copy rule. */
export const REFUSAL_COPY: Record<SubjectRefusal, string> = {
  symbol_required: 'Enter a ticker.',
  symbol_invalid: 'A ticker is up to 20 letters, digits, dots or dashes.',
  company_name_invalid: 'Enter the security name, 2 to 200 characters.',
  currency_invalid: 'A currency is a three letter code, such as USD.',
  mic_invalid: 'A market code is four characters, such as XNAS.',
}

/**
 * Could what the user typed be a ticker at all?
 *
 * Used to decide whether to OFFER registration. Deliberately stricter than
 * `SYMBOL_PATTERN`: a query with a space is a company-name search, and
 * inviting someone to register `united health group` as a symbol is noise.
 * They can still register from the name search, which supplies the ticker
 * separately.
 */
export function couldBeTicker(query: string): boolean {
  const q = query.trim().toUpperCase()
  return q.length >= 1 && q.length <= 20 && SYMBOL_PATTERN.test(q)
}

export type DiscoveryOffer =
  /** Local rows answered. Nothing to offer. */
  | { kind: 'local_results' }
  /** Nothing local, and the query cannot be a ticker. Say so, offer nothing. */
  | { kind: 'no_match'; query: string }
  /** Nothing local, the query could be a ticker. Offer to look it up. */
  | { kind: 'offer_lookup'; symbol: string }

/**
 * What the dropdown should show.
 *
 * `isSearching` matters: an empty result WHILE a request is in flight is not
 * an absence, and offering to register a ticker that is about to appear in
 * the list one keystroke later is how a duplicate gets made.
 */
export function discoveryOffer(args: {
  query: string
  localCount: number
  isSearching: boolean
}): DiscoveryOffer | null {
  const query = args.query.trim()
  if (!query) return null
  if (args.localCount > 0) return { kind: 'local_results' }
  if (args.isSearching) return null
  if (couldBeTicker(query)) return { kind: 'offer_lookup', symbol: query.toUpperCase() }
  return { kind: 'no_match', query }
}
