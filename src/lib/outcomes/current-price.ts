/**
 * What "current price" means when a decision is measured against today.
 *
 * ── A3: this is now an ADAPTER, not an authority ─────────────────────────
 *
 * This module used to own its own three-step ladder. It no longer decides
 * anything: it builds candidates, asks `resolveCurrentPrice` for the
 * `valuation` purpose, and translates the verdict into the shape this
 * module's callers already consume.
 *
 * That matters because the defect F-013 exists to close was never one bad
 * ladder -- it was FOUR of them. One instrument showed four prices on one
 * screen because `portfolio_holdings.price`, `assets.current_price`, the
 * asset header and the recommendation card each had their own rule, and
 * nothing could notice they disagreed. Fixing the rule here and leaving the
 * others alone would have produced a fifth opinion. So the rule moved out
 * and only the translation stayed.
 *
 * The ladder, and the reasoning behind it, now lives in
 * `src/lib/pricing/authority.ts` and `src/lib/pricing/purpose.ts`.
 *
 * ── The defect this module originally closed, preserved ──────────────────
 *
 * Outcomes measured every decision against `assets.current_price`. That
 * column has no timestamp anywhere in the schema and is written by whatever
 * last touched the asset row -- on this project it was last written on
 * 2026-08-18, a month behind the closes it sits beside, and it is NULL for
 * 83 of 149 current positions. Bogey Cap's MSFT trade, executed at 501.11
 * against a 497.12 close, was reported as -23.1% and -$19K because the
 * comparison price was 385.20 from a month earlier.
 *
 * ── What changed in behaviour, stated plainly ────────────────────────────
 *
 * Previously, when no close was cached, this returned `assets.current_price`
 * UNDATED and merely flagged `stale: true`. A caller that ignored the flag --
 * and the number is the easiest thing to read off the object -- got the exact
 * value that produced the -23.1%.
 *
 * The `valuation` purpose sets `allowUndated: false`, so that candidate is
 * now REFUSED and this function returns null. Null already meant "no entry in
 * the price map" to the only caller, which downstream renders as unavailable
 * rather than as a wrong number. An undated price is not a cheap
 * approximation of a dated one; it is a number nobody can date, and a
 * decision outcome computed from it is unfalsifiable.
 *
 * A close older than the policy is still USED -- it is dated, and a dated old
 * price whose age the reader can see beats an undated one they cannot -- and
 * comes back as `degraded`, carrying the sentence the surface should show.
 *
 * Nothing here fetches. It decides between values the caller already read.
 */

import {
  disclosureFor,
  resolveCurrentPrice,
  type PriceCandidates,
  type PriceFreshness,
  type PriceResolution,
} from '../pricing/authority'
import type { PriceBasis } from '../market-data/price-adjustment'

export interface CurrentPrice {
  price: number
  /** The close's date, or null where the value carries no date at all. */
  asOf: string | null
  /** Older than the daily-close policy allows, or undated. Say so in the UI. */
  stale: boolean
  /**
   * The authority's own classification, so a surface can distinguish "a few
   * days old" from "no longer evidence of value". `stale` collapses both into
   * one boolean and is kept only for existing callers.
   */
  freshness: PriceFreshness
  /** Days between `asOf` and now, or null when undated. */
  ageDays: number | null
  /** ISO 4217 major-unit code, or null when no provider stated one. */
  currency: string | null
  /** One sentence to show beside the figure, or null when nothing is wrong. */
  concern: string | null
}

/** A cached daily close, as `price_history_cache` stores it. */
export interface CachedClose {
  close: number | string | null
  date: string
  /**
   * What was done to this bar, from `price_history_cache.price_basis`.
   *
   * Optional, and absent on every row today: the column arrives with
   * `20261203020000` and stays NULL until the backfill populates it. A caller
   * that does not select it leaves this `undefined`, which the basis gate in
   * `markFor` reads as "not declared" rather than as "fine". See
   * `src/lib/market-data/basis-compatibility.ts`.
   */
  priceBasis?: PriceBasis | null
}

/**
 * The price a decision should be measured against today.
 *
 * `assetPrice` is `assets.current_price` -- offered to the resolver as the
 * labelled legacy candidate, which the `valuation` purpose refuses because it
 * is undated. It is still passed rather than dropped at the call site, so the
 * refusal is recorded by the authority instead of being a silent omission
 * here.
 */
export function currentPriceFor(
  latestClose: CachedClose | null | undefined,
  assetPrice: number | string | null | undefined,
  now: number = Date.now(),
): CurrentPrice | null {
  return toCurrentPrice(resolveCurrentPriceFor(latestClose, assetPrice, now))
}

/**
 * The same resolution, undiminished.
 *
 * `CurrentPrice` is a lossy projection: it cannot express `blocked` versus
 * `refused`, and it drops the provider and the quoting unit. A surface that
 * needs to explain itself -- or any new consumer -- should take this and read
 * the verdict, rather than take the number and guess.
 */
export function resolveCurrentPriceFor(
  latestClose: CachedClose | null | undefined,
  assetPrice: number | string | null | undefined,
  now: number = Date.now(),
): PriceResolution {
  return resolveCurrentPrice(candidatesFor(latestClose, assetPrice), 'valuation', { now })
}

/**
 * Translate the two stores this module reads into authority candidates.
 *
 * `price_history_cache` rows carry no provider or currency column, so neither
 * is asserted here. The authority reports `currency: null` rather than
 * defaulting to USD, which is the behaviour the currency rules require: a
 * figure with no stated currency is a bare number, not a dollar amount.
 */
function candidatesFor(
  latestClose: CachedClose | null | undefined,
  assetPrice: number | string | null | undefined,
): PriceCandidates {
  return {
    storedClose: latestClose?.date
      ? {
          price: latestClose.close,
          effectiveAt: latestClose.date,
          origin: 'stored_close',
          provider: 'tesseract',
          // A daily close IS the regular session's print, which is the one
          // piece of session metadata this store does establish.
          session: 'regular_close',
        }
      : null,
    legacyAssetPrice:
      assetPrice != null
        ? {
            price: assetPrice,
            // Undated by construction: the column has no `as of` anywhere in
            // the schema. Null is the honest value, and it is what causes the
            // valuation purpose to refuse it.
            effectiveAt: null,
            origin: 'legacy_asset_column',
            provider: 'tesseract',
          }
        : null,
  }
}

function toCurrentPrice(r: PriceResolution): CurrentPrice | null {
  // `refused` and `unavailable` both mean "no number a valuation may use".
  // They are kept distinct by the authority and collapsed only here, because
  // the one existing caller treats a missing map entry as unavailable either
  // way. A caller that needs the distinction should use
  // `resolveCurrentPriceFor` instead.
  if (r.state === 'refused' || r.state === 'unavailable') return null

  return {
    price: r.price.price,
    asOf: r.price.effectiveAt,
    stale: r.state !== 'ok',
    freshness: r.price.freshness,
    ageDays: r.price.ageDays,
    currency: r.price.currency,
    concern: disclosureFor(r),
  }
}
