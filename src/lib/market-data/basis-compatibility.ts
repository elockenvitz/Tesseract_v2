/*
 * Is this price compatible with this quantity?
 *
 * ── The defect this exists to prevent ───────────────────────────────────────
 *
 * Measured on production, 2026-12-03. Ten held positions where the book mark
 * and the newest cached close disagree by more than 2.5x:
 *
 *   BKNG   book 4,985.00   close   151.18   32.97x
 *   NFLX   book   780.20   close    60.29   12.94x
 *   DECK   book   895.20   close    82.97   10.79x
 *   NOW    book   942.30   close    89.64   10.51x
 *   TTD    book   108.30   close    14.94    7.25x
 *   ... and LULU, HUBS, NET, AMD, AVB
 *
 * BKNG holds 546 shares. At the cached close that is $82,544 against a book
 * value of $2,721,810 -- an apparent 97% loss on a position whose economic
 * value has not changed.
 *
 * The cause is NOT a bad price and NOT a bad share count. Both are correct
 * about their own basis:
 *
 *   - `price_history_cache` stores Yahoo `v8` chart data, which is
 *     BACK-ADJUSTED for splits. Established by measurement: a day-over-day
 *     scan for any move beyond +-50% across those symbols returns ZERO rows,
 *     and BKNG's entire 253-row series spans 144.91-219.68 with no $5,000
 *     value anywhere in it. A raw series through a large split would show one
 *     enormous single-day drop; a back-adjusted one shows none.
 *   - `portfolio_holdings.shares` is UNADJUSTED. Nothing multiplied 546 by the
 *     split factor.
 *
 * Multiplying a split-adjusted price by an unadjusted quantity is a category
 * error. It is not an approximation that is slightly off; it is wrong by
 * exactly the split factor, and it corrupts the weight of every OTHER position
 * in the same book through the denominator.
 *
 * ── Why a separate module, and why it holds no arithmetic ──────────────────
 *
 * `no-new-valuation-engine.test.ts` exists because this product grew five
 * independent valuation engines one at a time. So this file computes no market
 * value, no weight and no quantity. It answers one yes/no question, and
 * `markFor` -- the single pricing authority -- asks it.
 *
 * The shape is deliberately the same as `target-basis.ts` and
 * `sizing-price.ts`: a pure predicate with one owner, so a regression test can
 * exercise the production rule instead of a copy of it. That lesson was paid
 * for twice.
 *
 * ── Why UNKNOWN is not treated as compatible ────────────────────────────────
 *
 * `price_basis` will be NULL on every existing row until the backfill runs,
 * and the backfill deliberately refuses to guess where the source is
 * ambiguous. A NULL that read as "fine" would make this gate vacuous on
 * exactly the rows it was built for. So an unknown basis is reported as
 * unknown and the caller decides -- and for an ACTIONABLE read the caller must
 * decide against it.
 */

import type { PriceBasis } from './price-adjustment'

/**
 * The basis a share count is on.
 *
 * `as_recorded` is the honest default for `portfolio_holdings`: the quantity
 * is whatever the holdings source wrote, and nothing records whether that
 * source had applied a corporate action. It is NOT a synonym for `raw` --
 * saying "unadjusted" would claim knowledge the row does not carry.
 */
export type QuantityBasis =
  /** Exactly what the holdings source supplied. Adjustment state unknown. */
  | 'as_recorded'
  /** Verified to reflect every corporate action up to the valuation date. */
  | 'corporate_action_adjusted'
  /** Verified NOT to reflect a known pending corporate action. */
  | 'pre_event'

export type Compatibility =
  /** Safe to multiply. */
  | 'compatible'
  /** Provably mismatched: a known unapplied event stands between them. */
  | 'incompatible'
  /** Cannot be established. Never treat as compatible for an actionable read. */
  | 'unknown'

export interface BasisVerdict {
  compatibility: Compatibility
  /** Stable machine-readable reason. Rendered nowhere; logged and asserted. */
  code: string
  /**
   * Whether an ACTIONABLE figure -- a market value, a weight, an order
   * quantity -- may be derived from this pair.
   *
   * Only `compatible` is usable. `unknown` is not, by the rule above.
   */
  usableForActionable: boolean
}

const VERDICTS = {
  ok: {
    compatibility: 'compatible',
    code: 'ok',
    usableForActionable: true,
  },
  priceBasisUnknown: {
    compatibility: 'unknown',
    code: 'price_basis_unknown',
    usableForActionable: false,
  },
  adjustedPriceAsRecordedQuantity: {
    compatibility: 'unknown',
    code: 'adjusted_price_vs_as_recorded_quantity',
    usableForActionable: false,
  },
  unappliedEvent: {
    compatibility: 'incompatible',
    code: 'unapplied_corporate_action',
    usableForActionable: false,
  },
  dividendAdjustedNotActionable: {
    compatibility: 'incompatible',
    code: 'dividend_adjusted_price_is_not_a_quote',
    usableForActionable: false,
  },
} as const satisfies Record<string, BasisVerdict>

export interface BasisInputs {
  priceBasis: PriceBasis | null | undefined
  quantityBasis: QuantityBasis
  /**
   * True when a verified corporate action with an effective date at or before
   * the valuation date has NOT been applied to this position.
   *
   * Supplied by the corporate action registry once it exists. Until then every
   * caller passes `false`, and the gate still catches the ten positions above
   * through `adjusted_price_vs_as_recorded_quantity`.
   */
  hasUnappliedEvent?: boolean
}

/**
 * Whether a price and a quantity may be multiplied together.
 *
 * Ordered most-certain first: a known unapplied event is a proof of mismatch
 * and outranks everything, because it is the one case where we can say the two
 * sides are definitely on different bases rather than merely unverified.
 */
export function assessBasisCompatibility(inputs: BasisInputs): BasisVerdict {
  const { priceBasis, quantityBasis, hasUnappliedEvent = false } = inputs

  // Proof of mismatch. Outranks an unknown basis: we KNOW an event stands
  // between these two numbers, whatever the price is labelled.
  if (hasUnappliedEvent) return VERDICTS.unappliedEvent

  /*
   * A dividend-adjusted series is never a quote.
   *
   * It is a total-return construction: the historical prices are reduced so
   * that reinvested dividends make the series continuous. No share ever traded
   * at those numbers. `CLAUDE.md`'s provenance rule and the brief's SS19 both
   * say so, and it is checked before the unknown-basis case so that a
   * dividend-adjusted row is reported as INCOMPATIBLE rather than merely
   * unverified -- the distinction matters to an operator reading the code.
   */
  if (priceBasis === 'split_and_dividend_adjusted') {
    return VERDICTS.dividendAdjustedNotActionable
  }

  if (priceBasis == null || priceBasis === 'unknown') {
    return VERDICTS.priceBasisUnknown
  }

  /*
   * The ten-position case.
   *
   * A split-adjusted price against a quantity whose adjustment state is merely
   * "whatever the source wrote" cannot be verified compatible. It may happen to
   * be fine -- a position opened after the last split is on the same basis by
   * accident -- and that is exactly why this is `unknown` rather than
   * `incompatible`. We cannot prove it is wrong; we can prove we do not know.
   *
   * For an actionable figure, not knowing is sufficient to refuse.
   */
  if (priceBasis === 'split_adjusted' && quantityBasis === 'as_recorded') {
    return VERDICTS.adjustedPriceAsRecordedQuantity
  }

  /*
   * A raw price against an as-recorded quantity is the historical default and
   * is compatible: both are "as the venue and the custodian saw it", with no
   * adjustment applied to either. This is the pair that every pre-existing
   * holding and its original transaction price are on.
   */
  return VERDICTS.ok
}

/**
 * The one-line form `markFor` uses.
 *
 * Separate from the verdict so the authority can keep its own control flow and
 * this module keeps no knowledge of what a mark is.
 */
export function isUsableForActionable(inputs: BasisInputs): boolean {
  return assessBasisCompatibility(inputs).usableForActionable
}
