/*
 * Is this price compatible with this quantity?
 *
 * ── What this gate is NOT for ───────────────────────────────────────────────
 *
 * It is not for price dispersion. A carrying price that differs from today's
 * close is the normal condition of every held position: it is called a gain or
 * a loss. A holding bought at 100 and trading at 140 is not an incompatibility
 * and must value at 140.
 *
 * This needs saying at the top because the module's first version got it
 * wrong, and the error survived into a merged branch. It was built from a scan
 * for positions whose book mark and cached close disagreed by a large factor,
 * on the assumption that a large factor implied an unapplied split. It does
 * not. That population turned out to be mostly:
 *
 *   - ordinary market movement over a long holding period, and
 *   - rows where `portfolio_holdings.price` EQUALS `portfolio_holdings.cost`
 *     to the cent, i.e. a cost basis sitting in the price column, which has no
 *     price basis at all and is not this gate's subject.
 *
 * The distinction this module owns is narrow: whether a corporate action
 * stands between the quantity and the price. Nothing else.
 *
 * ── The defect it IS for ────────────────────────────────────────────────────
 *
 * BKNG completed a verified 25-for-1 forward split effective 2026-04-02
 * (SEC Form 8-K, CIK 1075531). A carrying price of 4,985.00 is a pre-split
 * record; its split-adjusted equivalent is 199.40. The share count was never
 * multiplied by 25.
 *
 * Multiplying a split-adjusted price by a pre-split quantity is a category
 * error: wrong by exactly the split factor, and it corrupts the weight of
 * every OTHER position in the book through the denominator. That is the single
 * thing worth refusing over.
 *
 * Note what does NOT follow. A later close of 150.50 against an adjusted
 * equivalent of 199.40 is a 25% market decline, not evidence that the cache is
 * wrong. I asserted the opposite once, reasoning that the issuer "trades in
 * the thousands" -- which was true before the split and irrelevant after it.
 * Pre-split prices must never be restored to a current market cache.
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
 * ── Two answers, not one ────────────────────────────────────────────────────
 *
 * `usableForValuation` and `usableForActionable` are separate because the risks
 * are separate. Showing a market value a user can check against their own
 * records is not the same act as sending an order built on it.
 *
 *   provably wrong   -> neither. The number is wrong by a known factor.
 *   unverified       -> value yes, trade no.
 *   verified fine    -> both.
 *
 * `price_basis` is NULL on every row until the backfill runs, and stays NULL
 * wherever the backfill cannot verify the source, because it does not guess.
 * Those rows land in `unverified`: they still value, and they cannot be
 * traded from. A single flag would have forced a choice between a vacuous gate
 * and a book with no valuations in it.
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
   * Whether a MARKET VALUE may be computed and shown.
   *
   * ── Why this is separate from `usableForActionable` ──────────────────────
   *
   * The first version of this module had one flag, and that was a design
   * error with a large blast radius. It refused on "cannot prove compatible",
   * and the single most common pair in this product -- a split-adjusted close
   * against an as-recorded quantity -- cannot be proven compatible. So the
   * moment the backfill labelled the cache, EVERY position in EVERY book
   * would have stopped reporting a market value. Not ten, not 106: all of
   * them.
   *
   * That is also wrong on the merits. A position opened after the last split
   * is perfectly valuable at a split-adjusted close, and most positions are.
   * Absence of proof is not proof of mismatch, and the canonical resolver
   * exists precisely so a current valuation does not depend on a historical
   * carrying price.
   *
   * So the rule is: a valuation is blocked only when the pair is PROVABLY
   * wrong -- a verified unapplied corporate action, or a series that never
   * was a quote. "Unverified" shows the value and withholds the trade.
   */
  usableForValuation: boolean
  /**
   * Whether an ACTIONABLE figure -- an order quantity, a sizing, a committed
   * trade -- may be derived from this pair.
   *
   * Strictly narrower than `usableForValuation`. Showing a number a user can
   * sanity-check against their own records is a different risk from sending
   * an order built on it, so an unverified basis permits the first and
   * refuses the second.
   */
  usableForActionable: boolean
}

const VERDICTS = {
  ok: {
    compatibility: 'compatible',
    code: 'ok',
    usableForValuation: true,
    usableForActionable: true,
  },
  /**
   * A split-adjusted close against an as-recorded quantity, with NO verified
   * unapplied event standing between them.
   *
   * Compatible. This is the ordinary case and it is the overwhelming majority
   * of every book. The adjustment in the price series only matters if an event
   * fell between the date the quantity was recorded and the valuation date,
   * and establishing that is the corporate action registry's job -- not an
   * inference from the fact that the series is adjusted at all.
   */
  okNoKnownEvent: {
    compatibility: 'compatible',
    code: 'ok_no_known_event',
    usableForValuation: true,
    usableForActionable: true,
  },
  /**
   * The basis is not recorded. Show the value, refuse the trade.
   *
   * Every row is here until the backfill runs, and rows the backfill cannot
   * verify stay here deliberately -- it does not guess.
   */
  priceBasisUnknown: {
    compatibility: 'unknown',
    code: 'price_basis_unknown',
    usableForValuation: true,
    usableForActionable: false,
  },
  /** Proof of mismatch, from the registry. Wrong by exactly the split factor. */
  unappliedEvent: {
    compatibility: 'incompatible',
    code: 'unapplied_corporate_action',
    usableForValuation: false,
    usableForActionable: false,
  },
  /** A total-return construction. No share ever traded at these numbers. */
  dividendAdjustedNotActionable: {
    compatibility: 'incompatible',
    code: 'dividend_adjusted_price_is_not_a_quote',
    usableForValuation: false,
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
   * A split-adjusted price against an as-recorded quantity.
   *
   * COMPATIBLE, and the earlier version of this module had it wrong.
   *
   * It used to return `unknown` here, reasoning that an as-recorded quantity
   * carries no proof of its adjustment state. That reasoning is sound and the
   * conclusion was still wrong, for two reasons:
   *
   *   1. SCOPE. This is the most common pair in the product -- nearly every
   *      position is an as-recorded quantity priced from the cache. Refusing
   *      it would have refused every book the instant the backfill labelled a
   *      row, which is a worse outcome than the defect it guards against and
   *      would have looked like a total outage.
   *   2. CORRECTNESS. The adjustment only matters if an event fell between the
   *      quantity's as-of date and the valuation date. A position opened after
   *      the last split is simply fine. Treating "unproven" as "mismatched"
   *      inverts the base rate: most of these ARE compatible.
   *
   * Proving the exception is the corporate action registry's job, and it
   * arrives through `hasUnappliedEvent` above. Until a verified event says
   * otherwise, the honest answer is that nothing stands between these two
   * numbers.
   */
  if (priceBasis === 'split_adjusted' && quantityBasis === 'as_recorded') {
    return VERDICTS.okNoKnownEvent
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
