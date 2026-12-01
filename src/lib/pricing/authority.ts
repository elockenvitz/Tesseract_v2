/**
 * The canonical current-price authority (F-013 Phase A).
 *
 * ── The problem this replaces ────────────────────────────────────────────
 *
 * One instrument showed four prices on one screen: `portfolio_holdings.price`
 * and `assets.current_price` at 385.20, the asset header at 487.20, and the
 * recommendation card and chart at 492.57. Nothing was lying; each surface
 * had picked a different store and none of them carried an as-of, a provider
 * or a currency, so nothing could notice the disagreement.
 *
 * That is not a display bug. "NVDA is larger than its conviction" is a
 * judgment computed from one of those numbers, and it was stated flatly.
 *
 * ── What makes this an authority rather than a fifth opinion ─────────────
 *
 *  1. It RESOLVES, it does not FETCH. Callers hand it the candidates they
 *     already hold. So it cannot become a hidden request, it cannot disagree
 *     with the cache it read, and it is pure -- which is why the whole thing
 *     is testable from fixtures.
 *
 *  2. The answer is a VALUE OBJECT carrying its own provenance: price,
 *     currency and unit, effectiveAt, observedAt, provider, basis,
 *     adjustment, session, freshness. A consumer cannot take the number
 *     without the metadata, because there is no bare number to take.
 *
 *  3. PURPOSE is an argument. The same stored close is `ok` for a chart and
 *     `refused` for sizing, decided here once rather than by each consumer.
 *
 *  4. It never invents. There is no path that returns a price the caller did
 *     not supply, no default of 0, and no "now" substituted for an unknown
 *     effectiveAt.
 *
 * ── assets.current_price is NOT an authority here ────────────────────────
 *
 * It is accepted only as an explicitly-labelled legacy candidate, and it is
 * undated by construction -- the column has no timestamp anywhere in the
 * schema, and it is NULL for 83 of 149 current positions. Every purpose
 * except `informational` sets `allowUndated: false`, so it cannot reach a
 * valuation, a simulation, a sizing or an AI judgment. It survives only
 * where showing a number with a visible "no date recorded" caveat beats
 * showing nothing.
 *
 * ── Historical is a different question, on purpose ───────────────────────
 *
 * This module answers "what is it worth now". "What was the close on
 * 2026-06-16" is a lookup, not a resolution, and conflating them is exactly
 * how a historical valuation silently uses today's price. See
 * `NonResolvablePriceClass` in ./purpose.
 */

import {
  assessFreshness,
  type CurrencyUnit,
  type FreshnessPolicy,
} from '../market-data/freshness'
import { classifyQuotingCurrency } from '../market-data/currency'
import {
  adjustmentIsBlocking,
  LIVE_QUOTE_POLICY,
  purposePolicy,
  type PricePurpose,
  type UnfitBehaviour,
} from './purpose'

// ============================================================
// The nine properties
// ============================================================

/**
 * Whether the price is corporate-action adjusted.
 *
 * `'unknown'` is the honest answer for every price the product currently
 * stores, because `price_history_cache` has no adjustment column. It is a
 * first-class member rather than an absence so that a consumer reads
 * "nobody recorded this" instead of inferring `'raw'`.
 */
export type PriceAdjustment = 'raw' | 'adjusted' | 'unknown'

/**
 * Which trading session the price belongs to.
 *
 * `'unknown'` is again the common case and again deliberate. Deriving a real
 * session needs a per-venue market calendar, and `assets.exchange` is the
 * literal string 'Unknown' corpus-wide, so no calendar can be selected. A
 * surface must not imply a session it cannot establish, and a non-US
 * position must not be silently judged on a US calendar.
 */
export type MarketSession = 'regular_close' | 'intraday' | 'unknown'

/** Where in the ladder the number came from. Narrower than `PriceBasis`. */
export type PriceOrigin =
  | 'live_quote'
  | 'stored_close'
  | 'book_mark'
  | 'legacy_asset_column'

export type PriceFreshness = 'fresh' | 'stale' | 'severely_stale' | 'undated'

/** A resolved price, with everything needed to use it without guessing. */
export interface ResolvedPrice {
  readonly price: number
  /**
   * ISO 4217 code of the MAJOR unit. Pence quotes report GBP here.
   * Null when the provider stated no currency — never defaulted.
   */
  readonly currency: string | null
  /**
   * Set when the provider quotes in a minor unit, e.g. GBX/GBp pence.
   * `price` is left in the quoted unit; a display converts via this.
   * Never lowercase before matching: `GBp` and `GBP` differ only by case.
   */
  readonly currencyUnit: CurrencyUnit | null
  /** When the price was TRUE. Null only for a legacy undated candidate. */
  readonly effectiveAt: string | null
  /** When we learned it. Never substituted for `effectiveAt`. */
  readonly observedAt: string | null
  /** 'yahoo', 'eodhd', 'tesseract' for a derived/book value. */
  readonly provider: string
  readonly origin: PriceOrigin
  readonly adjustment: PriceAdjustment
  readonly session: MarketSession
  readonly freshness: PriceFreshness
  readonly ageDays: number | null
}

// ============================================================
// Candidates in
// ============================================================

/** One price a caller already holds, offered to the resolver. */
export interface PriceCandidate {
  price: number | string | null | undefined
  /** ISO 8601, or `YYYY-MM-DD` for a daily close. Null where genuinely unknown. */
  effectiveAt?: string | null
  observedAt?: string | null
  provider?: string | null
  origin: PriceOrigin
  /** Raw vendor currency code, e.g. 'USD', 'GBX', 'GBp'. */
  currency?: string | null
  adjustment?: PriceAdjustment | null
  session?: MarketSession | null
}

/**
 * The candidates for one instrument, in the order the brief specifies:
 *
 *   1. a reliable, appropriately dated market price   (live quote, then close)
 *   2. the latest suitable close, for labelled estimated sizing
 *   3. otherwise unavailable, so the caller can offer refresh or an
 *      authorized manual entry
 *
 * `bookMark` and `legacyAssetPrice` sit below all of that and are reachable
 * only by purposes that tolerate them.
 */
export interface PriceCandidates {
  liveQuote?: PriceCandidate | null
  storedClose?: PriceCandidate | null
  bookMark?: PriceCandidate | null
  legacyAssetPrice?: PriceCandidate | null
}

// ============================================================
// Resolution out
// ============================================================

export type PriceResolution =
  /** Fit for the stated purpose. Use it. */
  | { state: 'ok'; price: ResolvedPrice }
  /**
   * Usable, but the surface MUST say what is wrong with it. `concern` is a
   * sentence for a person, not a code.
   */
  | { state: 'degraded'; price: ResolvedPrice; concern: string; behaviour: 'label' }
  /**
   * Shown, but the action it would authorize is blocked. Distinct from
   * `refused` because the number is still worth displaying.
   */
  | { state: 'blocked'; price: ResolvedPrice; concern: string; behaviour: 'block_action' }
  /** Not usable for this purpose. A price may still be attached, for context. */
  | { state: 'refused'; price: ResolvedPrice | null; concern: string }
  /** No candidate existed at all. Distinct from refused, as the brief requires. */
  | { state: 'unavailable'; concern: string }

export interface ResolveOptions {
  now?: number
  /** Override the freshness window. Tests pin it; production should not. */
  policy?: FreshnessPolicy
}

const num = (v: number | string | null | undefined): number | null => {
  if (v == null) return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

/** `YYYY-MM-DD` is midnight UTC; anything else is parsed as given. */
function parseEffectiveAt(raw: string | null | undefined): number | null {
  if (!raw) return null
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

/** Default session when the candidate does not state one. */
function sessionFor(c: PriceCandidate): MarketSession {
  if (c.session) return c.session
  if (c.origin === 'live_quote') return 'intraday'
  // A `YYYY-MM-DD` effectiveAt is a session date, so it is a close. Anything
  // else is not establishable without a venue calendar -- see MarketSession.
  if (c.origin === 'stored_close' && c.effectiveAt && /^\d{4}-\d{2}-\d{2}$/.test(c.effectiveAt)) {
    return 'regular_close'
  }
  return 'unknown'
}

function buildResolved(
  c: PriceCandidate,
  price: number,
  freshness: PriceFreshness,
  ageDays: number | null,
): ResolvedPrice {
  const quoting = classifyQuotingCurrency(c.currency)
  return {
    price,
    /*
     * Null when the provider said nothing, NOT defaulted to 'USD'. A silent
     * USD default is how a pence-quoted London line ends up compared against
     * a dollar target, and the memo on currency display is explicit that an
     * unstated currency must render as a bare number rather than a guess.
     */
    currency: quoting.currency ?? null,
    currencyUnit: quoting.currencyUnit ?? null,
    effectiveAt: c.effectiveAt ?? null,
    // Never defaulted to now. An unknown observation time stays unknown.
    observedAt: c.observedAt ?? null,
    provider: c.provider ?? 'tesseract',
    origin: c.origin,
    adjustment: c.adjustment ?? 'unknown',
    session: sessionFor(c),
    freshness,
    ageDays,
  }
}

/** The candidate ladder, highest authority first. */
function ladder(candidates: PriceCandidates): PriceCandidate[] {
  return [
    candidates.liveQuote,
    candidates.storedClose,
    candidates.bookMark,
    candidates.legacyAssetPrice,
  ].filter((c): c is PriceCandidate => !!c && num(c.price) != null && num(c.price)! > 0)
}

function behaviourToResolution(
  behaviour: UnfitBehaviour,
  resolved: ResolvedPrice,
  concern: string,
): PriceResolution {
  if (behaviour === 'label') return { state: 'degraded', price: resolved, concern, behaviour: 'label' }
  if (behaviour === 'block_action') {
    return { state: 'blocked', price: resolved, concern, behaviour: 'block_action' }
  }
  return { state: 'refused', price: resolved, concern }
}

/**
 * Resolve the current price of one instrument for one purpose.
 *
 * Pure. Takes candidates the caller already holds; never fetches, never
 * invents, never substitutes `now` for an unknown date.
 */
export function resolveCurrentPrice(
  candidates: PriceCandidates | null | undefined,
  purpose: PricePurpose,
  options: ResolveOptions = {},
): PriceResolution {
  const { now = Date.now() } = options
  const pol = purposePolicy(purpose)

  const viable = candidates ? ladder(candidates) : []
  if (viable.length === 0) {
    return {
      state: 'unavailable',
      concern: 'No price is available for this instrument.',
    }
  }

  /*
   * ── Why this is two passes and not one ─────────────────────────────────
   *
   * The ladder is ordered by AUTHORITY, not by fitness, and those come
   * apart: a two-hour-old "live" quote outranks yesterday's close but is
   * worse evidence than it. A single pass that returned the first usable
   * answer would hand back the stale quote labelled "2 hours old" while a
   * perfectly fresh close sat one rung below, untouched.
   *
   * So: prefer the highest-authority candidate that is FULLY FIT; only if
   * none is, fall back to the highest-authority objection, so the caller
   * still gets the most informative reason and a number to show.
   *
   * A test caught this. The single-pass version passed every other case.
   */
  const objections: PriceResolution[] = []

  for (const c of viable) {
    const price = num(c.price) as number

    // ── Undated ───────────────────────────────────────────────────────────
    const effMs = parseEffectiveAt(c.effectiveAt)
    if (effMs == null) {
      const resolved = buildResolved(c, price, 'undated', null)
      const concern =
        c.origin === 'legacy_asset_column'
          ? 'This price comes from a stored column that records no date, so its age cannot be established.'
          : c.origin === 'book_mark'
            ? "This is the portfolio's own carrying price, and nothing records when it was last a market price."
            : 'This price carries no date, so its age cannot be established.'
      objections.push(
        pol.allowUndated
          ? behaviourToResolution(pol.onStale, resolved, concern)
          : { state: 'refused', price: resolved, concern },
      )
      continue
    }

    // ── Future dated. Never usable, by any purpose. ───────────────────────
    const startOfTomorrow = new Date(now).setUTCHours(24, 0, 0, 0)
    if (effMs >= startOfTomorrow) {
      objections.push({
        state: 'refused',
        price: buildResolved(c, price, 'undated', null),
        concern: `This price is dated ${c.effectiveAt}, which is in the future, so it cannot be a close.`,
      })
      continue
    }

    // ── Freshness ─────────────────────────────────────────────────────────
    const policy = options.policy
      ?? (c.origin === 'live_quote' ? LIVE_QUOTE_POLICY : pol.freshness)
    const verdict = assessFreshness(
      {
        value: price,
        source: { provider: c.provider ?? 'tesseract', via: 'derived' },
        observedAt: c.effectiveAt as string,
        effectiveAt: c.effectiveAt as string,
      },
      { ...policy, maxObservationAgeMs: undefined },
      now,
    )
    const ageMs = now - effMs
    const ageDays = verdict.ageDays ?? Math.floor(ageMs / 86_400_000)

    const isSevere = pol.severeAfterMs != null && ageMs > pol.severeAfterMs
    const isStale = verdict.state === 'stale'

    if (isSevere) {
      const resolved = buildResolved(c, price, 'severely_stale', ageDays)
      const concern =
        `This price is ${ageDays} day${ageDays === 1 ? '' : 's'} old `
        + `(as of ${c.effectiveAt}), which is too old to be evidence of what this is worth now.`
      objections.push(behaviourToResolution(pol.onSevere, resolved, concern))
      continue
    }

    if (isStale) {
      const resolved = buildResolved(c, price, 'stale', ageDays)
      const concern =
        `This price is ${ageDays} day${ageDays === 1 ? '' : 's'} old (as of ${c.effectiveAt}).`
      objections.push(behaviourToResolution(pol.onStale, resolved, concern))
      continue
    }

    // ── Fresh. One last gate: the adjustment semantics. ───────────────────
    const resolved = buildResolved(c, price, 'fresh', ageDays)
    if (
      pol.requiresKnownAdjustment
      && resolved.adjustment === 'unknown'
      && adjustmentIsBlocking(purpose)
    ) {
      objections.push({
        state: 'refused',
        price: resolved,
        concern: 'Nobody recorded whether this price is adjusted for corporate actions.',
      })
      continue
    }

    // Fully fit, and the highest-authority candidate that is. Done.
    return { state: 'ok', price: resolved }
  }

  /*
   * Nothing was fully fit. Return the HIGHEST-AUTHORITY objection rather
   * than the last one reached, so the caller gets the most informative
   * reason and, where one exists, a number it may still display.
   */
  return objections[0] ?? {
    state: 'unavailable',
    concern: 'No price is available for this instrument.',
  }
}

/**
 * Whether a resolution may drive a financial action.
 *
 * One predicate, so "can I act on this" is not re-derived per consumer with
 * slightly different ideas about `degraded`.
 */
export function isActionable(r: PriceResolution): boolean {
  return r.state === 'ok' || r.state === 'degraded'
}

/** The number, or null. Deliberately awkward to reach without the verdict. */
export function priceOf(r: PriceResolution): number | null {
  return r.state === 'unavailable' ? null : (r.price?.price ?? null)
}

/**
 * One sentence a surface can show beside the figure.
 *
 * Returns null when there is nothing to disclose, so a caller rendering this
 * unconditionally does not produce an empty caveat.
 */
export function disclosureFor(r: PriceResolution): string | null {
  if (r.state === 'ok') return null
  return r.concern
}
