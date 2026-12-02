/**
 * F-003b — a promotion must refuse an unresolved sizing rather than commit it.
 *
 * The first test reproduces the exact production row, from synthetic fixtures:
 *
 *   MSFT  source simulation  sizing_input "+0.5"
 *   target_shares NULL  delta_shares NULL  price_at_acceptance NULL
 *   execution_status "in_progress"   portfolio Global Equity Core
 *
 * That row is PRESERVED in production as evidence and is not what these tests
 * touch. What they prove is that the path which created it now refuses to.
 */
import { describe, it, expect } from 'vitest'
import {
  assessPromotionSizing,
  UnresolvedSizingError,
  type VariantSizingInput,
} from './promotion-sizing'

const BOOK = 'b7764e0d-add9-4a28-902b-5c91574213cc' // Global Equity Core
const OTHER_BOOK = '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5' // Concentrated Quality

/** A fully resolved variant. Each test spoils exactly one thing. */
const resolved = (over: Record<string, unknown> = {}): VariantSizingInput => ({
  id: 'v-1',
  assetSymbol: 'MSFT',
  sizingInput: '+0.5',
  portfolioId: BOOK,
  computed: {
    target_shares: 1200,
    delta_shares: 300,
    target_weight: 4.5,
    delta_weight: 0.5,
    notional_value: 1200 * 475.46,
    price_used: 475.46,
    price_as_of: '2026-12-01',
    price_basis: 'stored_close',
    ...over,
  },
})

const reasonsFor = (v: VariantSizingInput, into = BOOK): string[] => {
  const verdict = assessPromotionSizing(v, into)
  expect(verdict.promotable, 'expected this variant to be refused').toBe(false)
  return verdict.promotable ? [] : verdict.reasons
}

describe('F-003b: promoting a simulation that was never sized', () => {
  it('refuses the exact production MSFT shape, and says the instruction never resolved', () => {
    // `computed` is null: the variant carries an instruction and nothing else.
    // This is the row in production.
    const verdict = assessPromotionSizing(
      { id: 'v-msft', assetSymbol: 'MSFT', sizingInput: '+0.5', portfolioId: BOOK, computed: null },
      BOOK,
    )

    expect(verdict.promotable).toBe(false)
    if (verdict.promotable) return
    expect(verdict.reasons).toHaveLength(1)
    // The message has to name the instruction, because "+0.5" is the only
    // thing the PM wrote and the only thing they can act on.
    expect(verdict.reasons[0]).toContain('+0.5')
    expect(verdict.reasons[0]).toMatch(/never been sized|never resolved/i)
  })

  it('refuses when computed exists but resolved no share quantity', () => {
    const reasons = reasonsFor(resolved({ target_shares: null, delta_shares: null }))
    expect(reasons.join(' ')).toMatch(/no share quantity/i)
    expect(reasons.join(' ')).toContain('+0.5')
  })

  it('refuses a fractional share count, because rounding has not been applied', () => {
    const reasons = reasonsFor(resolved({ target_shares: 1200.4, delta_shares: null }))
    expect(reasons.join(' ')).toMatch(/not a whole number/i)
  })
})

describe('F-003b: the price must be usable AND datable', () => {
  it('refuses a missing price', () => {
    expect(reasonsFor(resolved({ price_used: null })).join(' ')).toMatch(/no usable price/i)
  })

  it('refuses a zero or negative price', () => {
    expect(reasonsFor(resolved({ price_used: 0 })).join(' ')).toMatch(/no usable price/i)
    expect(reasonsFor(resolved({ price_used: -12 })).join(' ')).toMatch(/no usable price/i)
  })

  it('refuses an UNDATED price, which is the book-mark trap', () => {
    // A positive, plausible number with no date. The shared bookable-price
    // gate judges staleness and cannot do it without a date, so a promotion
    // carrying one would pass a check that never really ran.
    const reasons = reasonsFor(resolved({ price_as_of: null }))
    expect(reasons.join(' ')).toMatch(/no effective date|staleness/i)
  })

  it('refuses a price with no recorded basis', () => {
    expect(reasonsFor(resolved({ price_basis: null })).join(' ')).toMatch(/no basis|provenance/i)
  })
})

describe('F-003b: shares and dollars must agree', () => {
  it('refuses when the notional contradicts shares x price', () => {
    // 1200 x 475.46 is 570,552. A notional of 100,000 means one of the two
    // numbers is wrong and the row cannot say which.
    const reasons = reasonsFor(resolved({ notional_value: 100_000 }))
    expect(reasons.join(' ')).toMatch(/disagree/i)
  })

  it('allows a difference smaller than a single share', () => {
    // The notional is the ROUNDED quantity's value, so sub-one-share drift is
    // legitimate and must not be treated as a contradiction.
    const verdict = assessPromotionSizing(
      resolved({ notional_value: 1200 * 475.46 - 300 }),
      BOOK,
    )
    expect(verdict.promotable).toBe(true)
  })

  it('compares on magnitude, so a sell with a negative delta still agrees', () => {
    const verdict = assessPromotionSizing(
      resolved({ target_shares: null, delta_shares: -300, notional_value: -300 * 475.46 }),
      BOOK,
    )
    expect(verdict.promotable).toBe(true)
  })
})

describe('F-003b: the variant must describe the book being promoted into', () => {
  it('refuses a variant sized against a different portfolio', () => {
    // `bulkPromoteFromSimulation` applied one caller-supplied portfolio id to
    // every variant while `lab_variants.portfolio_id` recorded the book each
    // was actually sized against. "+0.5% of Global Equity Core" promoted into
    // Concentrated Quality would carry the wrong share count at a weight that
    // means nothing there, and nothing could notice.
    const reasons = reasonsFor(resolved(), OTHER_BOOK)
    expect(reasons.join(' ')).toMatch(/different portfolio/i)
    expect(reasons.join(' ')).toContain(BOOK)
  })

  it('allows a variant with no portfolio recorded, taking the target book', () => {
    const v: VariantSizingInput = { ...resolved(), portfolioId: null }
    const verdict = assessPromotionSizing(v, BOOK)
    expect(verdict.promotable).toBe(true)
    if (!verdict.promotable) return
    expect(verdict.sizing.portfolioId).toBe(BOOK)
  })
})

describe('F-003b: what a resolved sizing is allowed to look like', () => {
  it('promotes a fully resolved variant and carries every number through', () => {
    const verdict = assessPromotionSizing(resolved(), BOOK)
    expect(verdict.promotable).toBe(true)
    if (!verdict.promotable) return

    expect(verdict.sizing).toMatchObject({
      targetShares: 1200,
      deltaShares: 300,
      targetWeight: 4.5,
      deltaWeight: 0.5,
      priceUsed: 475.46,
      priceAsOf: '2026-12-01',
      priceBasis: 'stored_close',
      portfolioId: BOOK,
    })
  })

  it('accepts a delta-only sizing, with no target weight', () => {
    // A trim or add expressed purely as a delta is a complete instruction.
    const verdict = assessPromotionSizing(
      resolved({ target_shares: null, target_weight: null, notional_value: 300 * 475.46 }),
      BOOK,
    )
    expect(verdict.promotable).toBe(true)
    if (!verdict.promotable) return
    expect(verdict.sizing.targetShares).toBeNull()
    expect(verdict.sizing.deltaShares).toBe(300)
  })

  it('accepts a resolved sizing with no notional at all', () => {
    // Nothing to contradict, so nothing to refuse.
    const verdict = assessPromotionSizing(resolved({ notional_value: null }), BOOK)
    expect(verdict.promotable).toBe(true)
  })

  it('accepts a zero-share result, which is a real answer and not a failure', () => {
    // "below the lot size, so trade nothing" is resolved. It moves no
    // position, so the shared price gate will pass it through, and that is
    // correct: the simulation DID produce an answer.
    const verdict = assessPromotionSizing(
      resolved({ target_shares: 0, delta_shares: null, notional_value: 0 }),
      BOOK,
    )
    expect(verdict.promotable).toBe(true)
  })
})

describe('F-003b: the refusal a PM actually reads', () => {
  it('reports EVERY unresolved variant, not just the first', () => {
    // A PM who selected eight variants needs the whole list, not to discover
    // them one failed promotion at a time.
    const err = new UnresolvedSizingError([
      { variantId: 'v-1', assetSymbol: 'MSFT', reasons: ['it has never been sized'] },
      { variantId: 'v-2', assetSymbol: 'AAPL', reasons: ['its price has no effective date'] },
      { variantId: 'v-3', assetSymbol: null, reasons: ['it resolved no share quantity'] },
    ])

    expect(err.name).toBe('UnresolvedSizingError')
    expect(err.refusals).toHaveLength(3)
    expect(err.message).toContain('MSFT')
    expect(err.message).toContain('AAPL')
    // Falls back to the id when there is no symbol, so no line is anonymous.
    expect(err.message).toContain('v-3')
    expect(err.message).toContain('Refusing to promote 3 trades')
  })

  it('says plainly that nothing was committed, because that is the recovery', () => {
    const err = new UnresolvedSizingError([
      { variantId: 'v-1', assetSymbol: 'MSFT', reasons: ['it has never been sized'] },
    ])
    expect(err.message).toContain('Nothing was committed')
    expect(err.message).toMatch(/re-size/i)
    expect(err.message).toContain('Refusing to promote 1 trade')
  })

  it('collects multiple reasons for one variant', () => {
    // A variant can be wrong in several ways at once and the PM should see
    // all of them rather than fix one and resubmit.
    const reasons = reasonsFor(
      resolved({ price_used: null, price_as_of: null, price_basis: null }),
    )
    expect(reasons.length).toBeGreaterThanOrEqual(3)
  })
})
