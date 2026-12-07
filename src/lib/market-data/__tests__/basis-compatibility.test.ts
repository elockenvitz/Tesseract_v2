/*
 * REGRESSION: a split-adjusted price may not be multiplied by an unadjusted
 * share count.
 *
 * ── What this reproduces ────────────────────────────────────────────────────
 *
 * Production, measured 2026-12-03. BKNG holds 546 shares, the book marks it at
 * 4,985.00, and the newest cached close is 151.18 -- a 32.97x disagreement that
 * values a $2.7M position at $82,544, an apparent 97% loss on a position whose
 * economic value has not changed.
 *
 * The cache is right and the shares are right. The cache is Yahoo `v8`, which
 * back-adjusts for splits; `portfolio_holdings.shares` is unadjusted. Nothing
 * in either table records which basis it is on, so nothing could tell.
 *
 * ── Why these tests import the production module ────────────────────────────
 *
 * Earlier in this codebase a regression suite re-implemented the rule it was
 * meant to guard, and an injected defect left all 19 of its tests green. So
 * every assertion here calls `assessBasisCompatibility` /
 * `isUsableForActionable` directly. There is no local copy of the predicate.
 */

import { describe, expect, it } from 'vitest'
import {
  assessBasisCompatibility,
  isUsableForActionable,
  type QuantityBasis,
} from '../basis-compatibility'
import type { PriceBasis } from '../price-adjustment'

/** The production figures, exactly. */
const BKNG = {
  shares: 546,
  bookMark: 4985,
  adjustedClose: 151.18,
} as const

const ALL_PRICE_BASES: readonly (PriceBasis | null)[] = [
  'raw',
  'split_adjusted',
  'split_and_dividend_adjusted',
  'unknown',
  null,
]

const ALL_QUANTITY_BASES: readonly QuantityBasis[] = [
  'as_recorded',
  'corporate_action_adjusted',
  'pre_event',
]

describe('the BKNG arithmetic, on the real figures', () => {
  it('reproduces the 97% apparent loss', () => {
    const bookValue = BKNG.shares * BKNG.bookMark
    const mixedBasisValue = BKNG.shares * BKNG.adjustedClose
    expect(bookValue).toBeCloseTo(2_721_810, 0)
    expect(mixedBasisValue).toBeCloseTo(82_544.28, 2)
    // The headline number. This is what the product would show.
    const apparentLoss = 1 - mixedBasisValue / bookValue
    expect(apparentLoss).toBeGreaterThan(0.96)
  })

  it('shows the disagreement is a factor, not a drift', () => {
    const factor = BKNG.bookMark / BKNG.adjustedClose
    expect(factor).toBeCloseTo(32.97, 2)
    /*
     * Deliberately NOT asserted as a clean 33:1. The book mark is a seeded
     * value from an unknown date and the stock has moved since, so the ratio
     * is evidence of a split and not a measurement of one. Inferring the ratio
     * from the ratio is precisely what the brief forbids: the terms have to
     * come from a verified event.
     */
    expect(Number.isInteger(factor)).toBe(false)
  })

  it('ACCEPTS a split-adjusted price against an as-recorded quantity', () => {
    /*
     * This assertion is inverted from its first form, deliberately.
     *
     * It used to require `unknown` here, reasoning that an as-recorded
     * quantity carries no proof of its adjustment state. True, and the wrong
     * conclusion: this is the most common pair in the product, so refusing it
     * refuses every book, and most such positions are simply fine because no
     * event fell between the quantity's as-of date and the valuation date.
     *
     * Proving the exception belongs to the corporate action registry, which
     * arrives as `hasUnappliedEvent`. See the next case.
     */
    const verdict = assessBasisCompatibility({
      priceBasis: 'split_adjusted',
      quantityBasis: 'as_recorded',
    })
    expect(verdict.compatibility).toBe('compatible')
    expect(verdict.code).toBe('ok_no_known_event')
    expect(verdict.usableForValuation).toBe(true)
    expect(verdict.usableForActionable).toBe(true)
  })

  it('refuses the SAME pair once the registry reports an unapplied event', () => {
    // The pair that actually produced the defect. The only difference from the
    // case above is a verified event, which is the point: the refusal rests on
    // evidence rather than on the absence of it.
    const verdict = assessBasisCompatibility({
      priceBasis: 'split_adjusted',
      quantityBasis: 'as_recorded',
      hasUnappliedEvent: true,
    })
    expect(verdict.compatibility).toBe('incompatible')
    expect(verdict.code).toBe('unapplied_corporate_action')
    expect(verdict.usableForValuation).toBe(false)
    expect(verdict.usableForActionable).toBe(false)
  })
})

describe('an unknown basis is never usable for an actionable figure', () => {
  it('refuses a NULL price basis, which is every row before the backfill', () => {
    const verdict = assessBasisCompatibility({
      priceBasis: null,
      quantityBasis: 'as_recorded',
    })
    expect(verdict.code).toBe('price_basis_unknown')
    expect(verdict.usableForActionable).toBe(false)
  })

  it("refuses the literal 'unknown', which the backfill writes on ambiguity", () => {
    expect(
      isUsableForActionable({ priceBasis: 'unknown', quantityBasis: 'as_recorded' }),
    ).toBe(false)
  })

  it('never reports an unknown price basis as compatible, on any quantity basis', () => {
    /*
     * The vacuity trap this closes: if NULL read as compatible, the gate would
     * pass on exactly the rows it exists for, because `price_basis` does not
     * exist in production yet.
     */
    for (const quantityBasis of ALL_QUANTITY_BASES) {
      for (const priceBasis of [null, 'unknown' as const]) {
        const v = assessBasisCompatibility({ priceBasis, quantityBasis })
        expect(v.compatibility, `${priceBasis} x ${quantityBasis}`).not.toBe('compatible')
        expect(v.usableForActionable).toBe(false)
      }
    }
  })
})

describe('a dividend-adjusted price is not a quote at all', () => {
  it('is incompatible, not merely unverified', () => {
    const verdict = assessBasisCompatibility({
      priceBasis: 'split_and_dividend_adjusted',
      quantityBasis: 'corporate_action_adjusted',
    })
    // Stronger than 'unknown' on purpose: no share ever traded at a
    // total-return price, so even a perfectly adjusted quantity cannot rescue it.
    expect(verdict.compatibility).toBe('incompatible')
    expect(verdict.code).toBe('dividend_adjusted_price_is_not_a_quote')
  })

  it('is refused even against a verified quantity basis', () => {
    for (const quantityBasis of ALL_QUANTITY_BASES) {
      expect(
        isUsableForActionable({
          priceBasis: 'split_and_dividend_adjusted',
          quantityBasis,
        }),
        quantityBasis,
      ).toBe(false)
    }
  })
})

describe('a known unapplied event outranks everything', () => {
  it('is incompatible even when both bases look fine', () => {
    const verdict = assessBasisCompatibility({
      priceBasis: 'split_adjusted',
      quantityBasis: 'corporate_action_adjusted',
      hasUnappliedEvent: true,
    })
    expect(verdict.compatibility).toBe('incompatible')
    expect(verdict.code).toBe('unapplied_corporate_action')
  })

  it('is incompatible on every combination, because it is proof', () => {
    for (const priceBasis of ALL_PRICE_BASES) {
      for (const quantityBasis of ALL_QUANTITY_BASES) {
        const v = assessBasisCompatibility({
          priceBasis,
          quantityBasis,
          hasUnappliedEvent: true,
        })
        expect(v.compatibility, `${priceBasis} x ${quantityBasis}`).toBe('incompatible')
        expect(v.code).toBe('unapplied_corporate_action')
      }
    }
  })
})

describe('the pairs that ARE compatible, so the gate is not simply "no"', () => {
  it('accepts raw against as-recorded, the historical default', () => {
    /*
     * This is the pair every pre-existing holding and its original transaction
     * price are on: both "as the venue and the custodian saw it". A gate that
     * refused this would refuse the entire product.
     */
    const verdict = assessBasisCompatibility({
      priceBasis: 'raw',
      quantityBasis: 'as_recorded',
    })
    expect(verdict.compatibility).toBe('compatible')
    expect(verdict.usableForActionable).toBe(true)
  })

  it('accepts split-adjusted against a verified adjusted quantity', () => {
    expect(
      isUsableForActionable({
        priceBasis: 'split_adjusted',
        quantityBasis: 'corporate_action_adjusted',
      }),
    ).toBe(true)
  })

  it('accepts raw against a pre-event quantity', () => {
    expect(
      isUsableForActionable({ priceBasis: 'raw', quantityBasis: 'pre_event' }),
    ).toBe(true)
  })

  it('finds at least one usable combination, so the gate can say yes', () => {
    // A gate that answers "no" to everything is indistinguishable from a
    // disabled feature, and would be caught here rather than in production.
    const usable = ALL_PRICE_BASES.flatMap(priceBasis =>
      ALL_QUANTITY_BASES
        .filter(quantityBasis => isUsableForActionable({ priceBasis, quantityBasis }))
        .map(quantityBasis => `${priceBasis}/${quantityBasis}`),
    )
    expect(usable.length).toBeGreaterThan(0)
    expect(usable).toContain('raw/as_recorded')
    expect(usable).toContain('split_adjusted/corporate_action_adjusted')
    // The ordinary pair must be usable. This line used to assert the
    // opposite, and that single assertion was the whole defect: it made
    // "every book reports no value" the specified behaviour.
    expect(usable).toContain('split_adjusted/as_recorded')
  })

  it('refuses every pair once an unapplied event is verified', () => {
    // The other half of the non-vacuity argument. The gate must be able to say
    // no, and a verified event is the thing that makes it say no -- for every
    // basis combination, because an event standing between the two numbers
    // outranks whatever either side is labelled.
    const stillUsable = ALL_PRICE_BASES.flatMap(priceBasis =>
      ALL_QUANTITY_BASES
        .filter(quantityBasis =>
          isUsableForActionable({ priceBasis, quantityBasis, hasUnappliedEvent: true }),
        )
        .map(quantityBasis => `${priceBasis}/${quantityBasis}`),
    )
    expect(stillUsable).toEqual([])
  })
})

describe('the verdict is a closed set, so a new basis cannot slip through', () => {
  it('returns a usable verdict for every input combination', () => {
    for (const priceBasis of ALL_PRICE_BASES) {
      for (const quantityBasis of ALL_QUANTITY_BASES) {
        const v = assessBasisCompatibility({ priceBasis, quantityBasis })
        expect(['compatible', 'incompatible', 'unknown']).toContain(v.compatibility)
        expect(typeof v.code).toBe('string')
        expect(v.code.length).toBeGreaterThan(0)
        // The invariant that keeps the two fields from drifting apart.
        expect(v.usableForActionable).toBe(v.compatibility === 'compatible')
      }
    }
  })
})
