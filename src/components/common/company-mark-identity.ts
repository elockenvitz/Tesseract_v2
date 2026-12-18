/**
 * The pure half of `CompanyMark`: which colour, and which letters.
 *
 * Separate from the component for two reasons. Fast refresh only works when
 * a module exports components alone, so a shared function living beside the
 * component silently breaks HMR for every file that imports it. And these
 * two are the testable part — a monogram and a palette index are decidable
 * without a DOM.
 */

/**
 * Eight pairs, each a Tailwind background and a foreground with enough
 * contrast on it for a two-character monogram at 11-13px.
 *
 * Deliberately desaturated: this mark sits beside prices and must not
 * out-shout them.
 */
export const MARK_PALETTE = [
  'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-100',
  'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-100',
  'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-100',
  'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100',
  'bg-violet-100 text-violet-800 dark:bg-violet-900 dark:text-violet-100',
  'bg-rose-100 text-rose-800 dark:bg-rose-900 dark:text-rose-100',
  'bg-cyan-100 text-cyan-900 dark:bg-cyan-900 dark:text-cyan-100',
  'bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-100',
] as const

/**
 * Stable across sessions and across machines.
 *
 * A plain FNV-1a style accumulation over the code units. The whole point of
 * the colour is RECOGNITION: AAPL must look like itself in global search and
 * on the asset header, every session, with no round trip and nothing to
 * persist. `Math.random`, a `Date`, or anything keyed on render order would
 * give the same company a different colour on every mount, which is the
 * opposite of the point.
 *
 * Hashed over the SYMBOL rather than the row's uuid, so the same company
 * reached by two ids still looks like itself.
 */
export function markPaletteIndex(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h) % MARK_PALETTE.length
}

/** The most characters the mark will draw. Four fits every US ticker. */
export const MARK_MAX_CHARS = 4

/**
 * The ticker, not a two-letter slice of it.
 *
 * ── Why this changed ──────────────────────────────────────────────────────
 *
 * It used to take the first two characters, so AAPL drew `AA`, NVDA drew
 * `NV` and AMZN drew `AM`. On a buy-side screen that is close to useless:
 * `AA` is Alcoa's actual ticker, and a reader scanning a list has to decode
 * the abbreviation of a symbol that was already the short form of the name.
 *
 * In this product the ticker IS the recognisable mark. Analysts speak in
 * tickers, the search box takes tickers, and four characters covers every US
 * listing, so the mark now draws the whole symbol and the caller scales the
 * type to fit. A monogram is what you fall back to when you have a NAME; a
 * ticker needs no monogram.
 *
 * Suffixes and separators still get trimmed — `BRK.B` draws `BRK`,
 * `0700.HK` draws `0700` — because the segment after the dot is an exchange
 * or share-class qualifier, not part of what identifies the company at a
 * glance. The full symbol stays in the accessible label either way.
 *
 * Only when there is no symbol at all does this fall back to initials from
 * the company name, which is the one case where two letters is the right
 * answer.
 */
/*
 * Legal forms, not brands. Stripped before initials are taken from a company
 * name. Deliberately short: a word only earns a place here when leaving it in
 * produces a mark that names the wrong company.
 */
const LEGAL_FORMS = new Set([
  'CORPORATION', 'CORP', 'INCORPORATED', 'INC', 'COMPANY', 'CO',
  'LIMITED', 'LTD', 'PLC', 'LLC', 'LP', 'GROUP', 'HOLDINGS', 'HOLDING',
  'AG', 'SA', 'NV', 'SE', 'AB', 'OYJ', 'AS', 'SPA', 'BV', 'KK',
  'AND', 'THE',
])

export function monogramFor(
  symbol?: string | null,
  name?: string | null,
  /*
   * Which of the two to draw when BOTH are available.
   *
   * 'ticker' is the default and what every list wants: at 24px a ticker is
   * the thing a reader scans for, and the initials of "Thermo Fisher
   * Scientific Inc." identify nothing.
   *
   * 'name' exists for one case -- a header that already prints the ticker
   * in large bold directly beside the mark, where drawing it twice says
   * nothing the second time. The COLOUR still comes from the symbol (see
   * `markPaletteIndex`, seeded on the symbol by its caller), so the same
   * company keeps the same hue on every surface and cross-surface identity
   * survives the change of letters.
   */
  prefer: 'ticker' | 'name' = 'ticker',
): string {
  const ticker = (symbol ?? '').trim().toUpperCase()
  const head = ticker.split(/[.\-/ ]/)[0]?.replace(/[^A-Z0-9]/g, '') ?? ''
  if (head.length >= 1 && prefer === 'ticker') return head.slice(0, MARK_MAX_CHARS)

  const words = (name ?? '').trim().toUpperCase().split(/\s+/).filter(Boolean)
  /* Asked for the name and there is none: the ticker beats an em dash. */
  if (words.length === 0 && head.length >= 1) return head.slice(0, MARK_MAX_CHARS)

  /*
   * Drop the legal form before taking initials. "NVIDIA Corporation" is one
   * brand with a suffix, not two words: its initials are "NV", and "NC"
   * reads as some other company entirely. Same for "Apple Inc." -> AP and
   * "UnitedHealth Group Incorporated" -> UN.
   */
  if (prefer === 'name') {
    const brand = words.filter(w => !LEGAL_FORMS.has(w.replace(/[.,]/g, '')))
    const use = brand.length > 0 ? brand : words
    if (use.length === 1) return use[0].slice(0, 2)
    if (use.length >= 2) return (use[0][0] ?? '') + (use[1][0] ?? '')
  }
  if (words.length >= 2) return (words[0][0] ?? '') + (words[1][0] ?? '')
  if (words.length === 1) return words[0].slice(0, 2)
  return '—'
}

/**
 * Type size for a mark of `length` characters, as a Tailwind class.
 *
 * The box is fixed — see `CompanyMark` for why a results list must not
 * reflow — so a four-character ticker has to shrink into the same square a
 * one-character ticker sits in. Returned as a class rather than a style so
 * it survives the same build pipeline as the rest of the component.
 */
export function markTextClass(length: number, size: 'sm' | 'md' | 'lg'): string {
  const scale = {
    sm: ['text-[10px]', 'text-[10px]', 'text-[8px]', 'text-[7px]'],
    md: ['text-xs', 'text-xs', 'text-[10px]', 'text-[9px]'],
    lg: ['text-sm', 'text-sm', 'text-xs', 'text-[10px]'],
  }[size]
  // 1-2 chars keep the base size; 3 and 4 step down once and twice.
  const i = Math.min(Math.max(length, 1), MARK_MAX_CHARS) - 1
  return scale[i] ?? scale[0]
}
