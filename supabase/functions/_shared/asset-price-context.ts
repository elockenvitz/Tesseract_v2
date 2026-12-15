/**
 * What ACT AI is allowed to say about what something is worth right now.
 *
 * ── The defect this exists for, measured in production ──────────────────────
 *
 * ai-chat built its asset context like this:
 *
 *     if (asset.current_price) prompt += `Current Price: $${asset.current_price}\n`;
 *
 * Three separate claims in one line, and on production data all three are
 * wrong for most instruments.
 *
 *   1. "Current". `assets.current_price` is a FOSSIL. Measured 2026-12-07 it
 *      is NULL for 844 of 912 assets, and where it is set it equals the
 *      holding's carrying mark: MSFT reads 385.20, identical to its 2026-11-30
 *      book price, while the genuine stored close on 2026-12-04 is 450. The
 *      column carries no timestamp at all, so nothing downstream can even
 *      discover how old it is.
 *
 *   2. "$". `price_history_cache.currency` is NULL on all 51,740 rows and
 *      `assets.exchange` is the literal string 'Unknown' corpus-wide, so no
 *      currency is established for any instrument. Printing a dollar sign
 *      asserts USD on a position that may be quoted in pence.
 *
 *   3. The silence. A price with no stated age reads as today's price. The
 *      recorded failure mode is ACT AI stating "NVDA is larger than its
 *      conviction" flatly, from a stale input, with no qualification -- which
 *      is the sentence `ai_context` in src/lib/pricing/purpose.ts was written
 *      to prevent.
 *
 * ── Why this is a port and not an import ────────────────────────────────────
 *
 * The frontend authority (`src/lib/pricing/authority.ts`) already defines the
 * right semantics, and already has a purpose for exactly this caller:
 * `ai_context`, which labels rather than refuses, on the stated grounds that
 * "an AI answer may use an old price only while saying how old".
 *
 * This runs in Deno and cannot import from `src/`. So the rules are restated
 * here, deliberately narrowly, and pinned to the frontend's own constants by a
 * test that reads both -- see src/lib/pricing/__tests__/ai-context-price.test.ts.
 * That test is the thing that keeps the two from drifting; this comment is not.
 *
 * What is NOT ported, because ai-chat has no use for it: live quotes (this
 * function never calls a provider), purposes other than `ai_context`, and the
 * block/refuse behaviours. A deliberately smaller surface, not an oversight.
 *
 * ── RLS posture ─────────────────────────────────────────────────────────────
 *
 * Reads `price_history_cache` through the CALLER-SCOPED client, never a
 * service-role one. That table's only policy is
 * `SELECT ... USING (auth.uid() IS NOT NULL)` to `public`, so a signed-in
 * caller may already read it from the browser and this widens nothing. It is
 * global reference data with no organization column, so there is no tenant
 * boundary to cross here. No policy, grant or table is changed.
 */

/** Past this, a daily close is old enough that a reader must be told. */
export const STALE_AFTER_DAYS = 5

/**
 * Past this, the number is a placeholder rather than evidence of value.
 * Mirrors SEVERE_STALE_AFTER_MS (30 days) in src/lib/pricing/purpose.ts.
 */
export const SEVERELY_STALE_AFTER_DAYS = 30

export type PriceOrigin = 'stored_close' | 'legacy_asset_column'
export type PriceFreshness = 'fresh' | 'stale' | 'severely_stale' | 'undated'

export interface AssetPriceContext {
  readonly price: number
  readonly origin: PriceOrigin
  /** The session date for a close. Null for the undated legacy column. */
  readonly effectiveAt: string | null
  readonly ageDays: number | null
  readonly freshness: PriceFreshness
  /** 'yahoo...', or 'tesseract' for the legacy column. Never invented. */
  readonly provider: string | null
  /**
   * ISO 4217, or null when nothing recorded one. NEVER defaulted to USD:
   * an unstated currency is printed as a bare number.
   */
  readonly currency: string | null
  /**
   * 'raw' | 'adjusted' | null. Null is the honest answer for every row
   * currently stored, and is why a split can go unnoticed.
   */
  readonly adjustment: string | null
}

/** Nothing could be resolved, and that is a fact worth stating too. */
export interface NoAssetPrice {
  readonly price: null
  readonly reason: 'no_candidate' | 'lookup_failed'
}

export type AssetPriceResult = AssetPriceContext | NoAssetPrice

export function hasPrice(r: AssetPriceResult): r is AssetPriceContext {
  return r.price !== null
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined) return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** `YYYY-MM-DD` is midnight UTC. Anything else is parsed as given. */
function parseEffectiveAt(raw: string | null | undefined): number | null {
  if (!raw) return null
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

export function classifyFreshness(ageDays: number | null): PriceFreshness {
  if (ageDays === null) return 'undated'
  if (ageDays > SEVERELY_STALE_AFTER_DAYS) return 'severely_stale'
  if (ageDays > STALE_AFTER_DAYS) return 'stale'
  return 'fresh'
}

/** One `price_history_cache` row, as ai-chat selects it. */
export interface StoredCloseRow {
  close?: number | string | null
  date?: string | null
  source?: string | null
  currency?: string | null
  price_basis?: string | null
}

/** The legacy `assets` columns, offered as the lowest candidate. */
export interface LegacyAssetRow {
  current_price?: number | string | null
}

/**
 * Rank the candidates ACT AI can have.
 *
 * A dated stored close OUTRANKS the legacy column unconditionally, even when
 * the close is years old. That is the opposite of a freshness preference and
 * it is deliberate: the legacy column's age is unknowable, so preferring it
 * for being "newer" would be preferring an unmeasurable claim over a
 * measurable one. An old close can be labelled; an undated fossil cannot.
 */
export function resolveAssetPrice(
  storedClose: StoredCloseRow | null | undefined,
  legacy: LegacyAssetRow | null | undefined,
  options: { now?: number } = {},
): AssetPriceResult {
  const now = options.now ?? Date.now()

  const close = num(storedClose?.close)
  if (close !== null) {
    const at = storedClose?.date ?? null
    const ms = parseEffectiveAt(at)
    const ageDays = ms === null ? null : Math.floor((now - ms) / 86_400_000)
    return {
      price: close,
      origin: 'stored_close',
      effectiveAt: at,
      ageDays,
      freshness: classifyFreshness(ageDays),
      provider: storedClose?.source ?? null,
      currency: storedClose?.currency ?? null,
      adjustment: storedClose?.price_basis ?? null,
    }
  }

  const legacyPrice = num(legacy?.current_price)
  if (legacyPrice !== null) {
    return {
      price: legacyPrice,
      origin: 'legacy_asset_column',
      // The column has NO timestamp. This is not a missing lookup, it is a
      // missing column, so the age is permanently unknown.
      effectiveAt: null,
      ageDays: null,
      freshness: 'undated',
      provider: 'tesseract',
      currency: null,
      adjustment: null,
    }
  }

  return { price: null, reason: 'no_candidate' }
}

/** Format a price without asserting a currency nobody recorded. */
export function formatPriceAmount(price: number, currency: string | null): string {
  const n = price.toFixed(2)
  if (!currency) return n
  // Never lowercase before matching: 'GBp' (pence) and 'GBP' differ by case.
  if (currency === 'GBp' || currency === 'GBX') return `${n} ${currency}`
  if (currency === 'USD') return `$${n}`
  return `${n} ${currency}`
}

/**
 * One line of prompt text, or a tool field, stating the price AND everything
 * needed to read it honestly.
 *
 * The label is load-bearing, not decoration: this string is what stops the
 * model asserting a stale mark as today's price, so every branch names the
 * origin and the age or says plainly that it cannot.
 */
export function describeAssetPrice(r: AssetPriceResult): string {
  if (!hasPrice(r)) {
    return r.reason === 'lookup_failed'
      ? 'Price: unavailable (the price lookup failed; do not infer a price).'
      : 'Price: none recorded for this instrument (do not infer or estimate one).'
  }

  const amount = formatPriceAmount(r.price, r.currency)
  const unit = r.currency ? '' : ' (currency not recorded)'

  if (r.origin === 'legacy_asset_column') {
    return `Price: ${amount}${unit} -- CARRYING MARK of unknown age from a legacy `
      + 'field, NOT a current market price. State that it is undated if you use it.'
  }

  const provider = r.provider ? `, source ${r.provider}` : ''
  const age = r.ageDays === null ? '' : ` (${r.ageDays} day${r.ageDays === 1 ? '' : 's'} old)`

  if (r.freshness === 'severely_stale') {
    return `Price: ${amount}${unit} -- stored close as of ${r.effectiveAt}${age}${provider}. `
      + 'This is more than 30 days old and is a PLACEHOLDER, not evidence of current '
      + 'value. If you use it, say how old it is.'
  }
  if (r.freshness === 'stale') {
    return `Price: ${amount}${unit} -- stored close as of ${r.effectiveAt}${age}${provider}. `
      + 'Not today\'s price. State the date if you use it.'
  }
  return `Price: ${amount}${unit} -- stored close as of ${r.effectiveAt}${provider}. `
    + 'This is a daily close, not a live quote.';
}

/**
 * Fetch the latest stored close for one asset, then resolve.
 *
 * `supabase` MUST be the caller-scoped client. Passing a service-role client
 * would read rows the caller cannot, which for this table changes nothing
 * today and would be a latent tenant bug the moment the table gains an
 * organization column.
 */
export async function loadAssetPrice(
  supabase: {
    from: (t: string) => {
      select: (c: string) => {
        eq: (c: string, v: unknown) => {
          order: (c: string, o: { ascending: boolean }) => {
            limit: (n: number) => Promise<{ data: unknown; error: unknown }>
          }
        }
      }
    }
  },
  asset: { symbol?: string | null; current_price?: number | string | null },
  options: { now?: number } = {},
): Promise<AssetPriceResult> {
  const symbol = (asset.symbol ?? '').trim().toUpperCase()
  if (!symbol) return resolveAssetPrice(null, asset, options)

  let rows: StoredCloseRow[] | null = null
  try {
    const { data, error } = await supabase
      .from('price_history_cache')
      .select('close, date, source, currency, price_basis')
      .eq('symbol', symbol)
      .order('date', { ascending: false })
      .limit(1)
    if (error) {
      // A failed lookup is NOT an absent price. Falling through to the legacy
      // fossil here would silently present a carrying mark as the best
      // available answer because the network blinked.
      return { price: null, reason: 'lookup_failed' }
    }
    rows = (data as StoredCloseRow[] | null) ?? []
  } catch {
    return { price: null, reason: 'lookup_failed' }
  }

  return resolveAssetPrice(rows[0] ?? null, asset, options)
}

/**
 * How many distinct symbols one cross-asset tool call will price.
 *
 * A cap rather than no cap, because this runs one lookup per symbol and a
 * tool call that silently fires ninety of them is a latency problem the
 * reader cannot see. 25 comfortably covers a decision inbox or a pipeline;
 * beyond that the caller is told how many it skipped so it can say so rather
 * than leaving the reader to assume everything was priced.
 */
export const MAX_SYMBOLS_PRICED = 25

export interface BatchPriceResult {
  /** Symbol (upper-cased) to its resolved price. */
  prices: Map<string, AssetPriceResult>
  /** Symbols not looked up because the cap was reached. */
  skipped: string[]
}

/**
 * Price several assets for ONE cross-asset tool result.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * `get_pending_decisions` returned `target_price` and no current price, so
 * ACT AI could not say what upside a recommendation implied. Asked to
 * summarise the decision inbox on deployed staging it answered, correctly
 * and uselessly: "I don't have a current price here, so I can't tell you
 * what upside it implies."
 *
 * That is the right behaviour given the input -- the model declined to
 * invent a number, which is exactly what `describeAssetPrice` exists to
 * produce -- but the input was the thing that was wrong. A recommendation
 * awaiting a ruling is a decision about a price, and the figure the PM needs
 * is the gap between the target and the tape.
 *
 * ── Why one lookup per symbol, and not one query ─────────────────────────
 *
 * The obvious batch -- `.in('symbol', symbols)` ordered by date -- cannot be
 * made correct without an unbounded limit. `price_history_cache` holds many
 * rows per symbol, so any row cap risks returning a thousand rows for the
 * most-traded name and NONE for a thinly-covered one, which would read as
 * "no price available" for exactly the assets whose prices are hardest to
 * check. A bounded fan-out of small indexed lookups is slower in the best
 * case and correct in every case.
 *
 * ── What a failure means ─────────────────────────────────────────────────
 *
 * A symbol whose lookup fails gets `lookup_failed`, NOT an absent price, and
 * `describeAssetPrice` renders those differently. Collapsing them would let
 * a network blink present the legacy carrying mark as the best available
 * answer -- see `loadAssetPrice`, which refuses the same fallback.
 */
export async function loadAssetPricesBySymbol(
  supabase: {
    from: (t: string) => {
      select: (c: string) => {
        eq: (c: string, v: unknown) => {
          order: (c: string, o: { ascending: boolean }) => {
            limit: (n: number) => Promise<{ data: unknown; error: unknown }>
          }
        }
      }
    }
  },
  assets: readonly { symbol?: string | null; current_price?: number | string | null }[],
  options: { now?: number; max?: number } = {},
): Promise<BatchPriceResult> {
  const max = options.max ?? MAX_SYMBOLS_PRICED

  /* Deduplicate on the upper-cased symbol, keeping the first legacy row seen
     for each, so two rows for one asset cost one lookup. */
  const bySymbol = new Map<string, { symbol?: string | null; current_price?: number | string | null }>()
  for (const a of assets) {
    const s = (a.symbol ?? '').trim().toUpperCase()
    if (!s) continue
    if (!bySymbol.has(s)) bySymbol.set(s, a)
  }

  const all = [...bySymbol.keys()]
  const take = all.slice(0, max)
  const skipped = all.slice(max)

  const settled = await Promise.all(
    take.map(async (s) => [s, await loadAssetPrice(supabase, bySymbol.get(s)!, options)] as const),
  )

  return { prices: new Map(settled), skipped }
}

/**
 * The gap between a stated target and the tape, as a fraction, or null.
 *
 * Null whenever the comparison would be a guess: no price, no target, a
 * non-positive price, or a price the resolver could not date at all. The
 * last one is the important case -- `legacy_asset_column` has no timestamp,
 * so "implied upside" computed against it is a number with no epoch, and
 * this product has already shipped one of those.
 *
 * Staleness is NOT a reason to return null. A five-week-old close still
 * supports "against the last close we have, which is five weeks old"; it is
 * the caller's job to carry that label, and `describeAssetPrice` provides
 * it. Suppressing the arithmetic would hide a real gap behind a caveat.
 */
export function impliedUpside(
  price: AssetPriceResult,
  targetPrice: number | string | null | undefined,
): number | null {
  if (!hasPrice(price)) return null
  if (price.origin === 'legacy_asset_column') return null
  if (!(price.price > 0)) return null
  const t = num(targetPrice)
  if (t === null || !(t > 0)) return null
  return (t - price.price) / price.price
}
