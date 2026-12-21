/**
 * Sizing a target weight against the denominator the book actually has.
 *
 * ── The defect ────────────────────────────────────────────────────────────
 *
 * A target weight was always converted with `s = w*N/p`, dividing by the
 * PRE-trade book total. On a portfolio with a cash line that is right: cash
 * leaves, the position arrives, NAV does not move.
 *
 * Seven production portfolios hold no cash line. There a purchase is not
 * funded from inside the book -- it ADDS to it -- so the weight has to be
 * solved against the POST-transaction denominator:
 *
 *     s1 = w*(N - s0*p) / (p*(1 - w))
 *
 * The numbers below are the real Brightwater Global Equity book, measured
 * from staging, which is the book the product demonstrates on.
 *
 * ── Why this matters beyond the arithmetic ────────────────────────────────
 *
 * `execute_decision_trade` solves the fixed point and REFUSES an approval
 * whose share count disagrees with its own. So before this was corrected the
 * Decision Inbox did not mis-size on an unfunded book -- it was refused
 * outright, every time, on the demo portfolio. The 458-share gap is what the
 * refusal was reporting.
 */
import { describe, it, expect } from 'vitest'
import { computeAcceptSizing, type AcceptSizingBasis } from '../accept-sizing'

/** Brightwater Global Equity, NVDA, as measured on staging 2026-12-19. */
const NAV = 243376052.07
const PRICE = 136.64500427246094
const SHARES = 137223

function basis(over: Partial<AcceptSizingBasis> = {}): AcceptSizingBasis {
  return {
    currentShares: SHARES,
    currentWeight: (SHARES * PRICE * 100) / NAV,
    price: PRICE,
    portfolioTotalValue: NAV,
    asOf: '2026-12-18',
    isNewPosition: false,
    priceBasis: 'stored_close',
    priceAsOf: '2026-12-18',
    registryOk: true,
    affectedSymbols: [],
    ...over,
  }
}

const size = (b: AcceptSizingBasis) =>
  computeAcceptSizing(b, '8', 'buy', 'asset-nvda', { symbol: 'NVDA', intent: 'commit' })

describe('a book funded by its own cash', () => {
  it('divides by the pre-trade book total, because NAV does not move', () => {
    const r = size(basis({ fundingModel: 'cash_funded' }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // 8% of 243,376,052.07 at 136.645... = 142,486 shares held, 5,263 bought.
    expect(r.computed.target_shares).toBe(142486)
    expect(r.computed.delta_shares).toBe(5263)
  })

  it('is what an omitted funding model falls back to', () => {
    // Not a safe default in general -- the commit path always states it --
    // but it must not CHANGE behaviour for callers that cannot yet supply it.
    const explicit = size(basis({ fundingModel: 'cash_funded' }))
    const omitted = size(basis())
    expect(explicit.ok && omitted.ok).toBe(true)
    if (!explicit.ok || !omitted.ok) return
    expect(omitted.computed.delta_shares).toBe(explicit.computed.delta_shares)
  })
})

describe('a model book with no cash line', () => {
  it('solves the weight against the book the purchase will have created', () => {
    const r = size(basis({ fundingModel: 'unfunded_model' }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // s1 = 0.08*(243,376,052.07 - 137,223*136.645...) / (136.645...*0.92)
    expect(r.computed.target_shares).toBe(142944)
    expect(r.computed.delta_shares).toBe(5721)
  })

  it('differs from the cash-funded answer by exactly the 458 shares the boundary refused on', () => {
    const cash = size(basis({ fundingModel: 'cash_funded' }))
    const model = size(basis({ fundingModel: 'unfunded_model' }))
    expect(cash.ok && model.ok).toBe(true)
    if (!cash.ok || !model.ok) return
    expect(model.computed.delta_shares! - cash.computed.delta_shares!).toBe(458)
  })

  it('reports the weight the trade will actually carry, not the one it aimed at', () => {
    const r = size(basis({ fundingModel: 'unfunded_model' }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    /*
     * This is the assertion that makes the fix observable to a person. The
     * cash-funded sizing REPORTED 8% and DELIVERED 7.9764%; this one reports
     * what it delivers. Rounded shares mean it will not be exactly 8.0000,
     * so the check is that it lands on target to within one lot.
     */
    expect(r.computed.target_weight).toBeGreaterThan(7.999)
    expect(r.computed.target_weight).toBeLessThan(8.001)
  })

  it('shows the cash-funded sizing landing BELOW its target, which is the bug', () => {
    const cash = size(basis({ fundingModel: 'cash_funded' }))
    expect(cash.ok).toBe(true)
    if (!cash.ok) return
    const shares = cash.computed.target_shares!
    const navAfter = NAV - SHARES * PRICE + shares * PRICE
    const landed = (shares * PRICE * 100) / navAfter
    expect(landed).toBeLessThan(7.98)
    expect(Number(landed.toFixed(4))).toBe(7.9764)
  })
})

describe('a book whose funding cannot be established', () => {
  it('refuses rather than guessing, because the two answers differ materially', () => {
    const r = size(basis({ fundingModel: 'unknown' }))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toMatch(/funding treatment has not been declared/)
    // And it tells the PM what would resolve it.
    expect(r.reason).toMatch(/Record a cash position/)
  })

  it('does not leak a share count a caller could use anyway', () => {
    const r = size(basis({ fundingModel: 'unknown' }))
    expect(r.ok).toBe(false)
    expect(r).not.toHaveProperty('computed')
  })
})

describe('what the fixed point does not apply to', () => {
  it('leaves a share-expressed size alone, funded or not', () => {
    const asShares = (b: AcceptSizingBasis) =>
      // Shares take a `#` prefix on this path -- a BARE integer parses as a
      // weight, which is why '142944' is rejected as a 142944% target.
      computeAcceptSizing(b, '#142944', 'buy', 'asset-nvda', { symbol: 'NVDA', intent: 'commit' })
    const cash = asShares(basis({ fundingModel: 'cash_funded' }))
    const model = asShares(basis({ fundingModel: 'unfunded_model' }))
    expect(cash.ok && model.ok).toBe(true)
    if (!cash.ok || !model.ok) return
    // A share count is already a share count. Only a WEIGHT needs re-solving.
    expect(model.computed.delta_shares).toBe(cash.computed.delta_shares)
  })

  it('refuses a target of 100% on an unfunded book instead of dividing by zero', () => {
    const r = computeAcceptSizing(
      basis({ fundingModel: 'unfunded_model' }),
      '100',
      'buy',
      'asset-nvda',
      { symbol: 'NVDA', intent: 'commit' },
    )
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toMatch(/100% or more cannot be solved/)
  })

  it('rounds toward zero on a sale, the same direction the boundary truncates in', () => {
    const r = computeAcceptSizing(
      basis({ fundingModel: 'unfunded_model' }),
      '4',
      'trim',
      'asset-nvda',
      { symbol: 'NVDA', intent: 'commit' },
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.computed.delta_shares).toBeLessThan(0)
    // Integral, and no further from zero than the real-valued answer.
    expect(Number.isInteger(r.computed.delta_shares)).toBe(true)
  })
})

/**
 * The two implementations of the fixed point must agree, share for share.
 *
 * `execute_decision_trade` re-derives the share count from its own locked read
 * and REFUSES an approval that disagrees. So these are not two engines whose
 * outputs are merely compared in review -- a divergence of one share blocks
 * the trade. That is a safe failure, but it is still a failure, and it is
 * exactly what happened before `applyFundingModel` was given the REQUESTED
 * weight instead of the post-rounding achieved one: 142,943 against the
 * boundary's 142,944.
 *
 * The expected values below were produced by PostgreSQL 17.11 evaluating the
 * boundary's own expression
 *
 *     trunc(w/100 * (nav - s0*p) / (p * (1 - w/100))) - s0
 *
 * in `numeric`, not by this file's arithmetic. They are a cross-check against
 * a different numeric type, which is the only part of this that a shared
 * helper could not establish.
 */
describe('the TypeScript and PostgreSQL fixed points agree', () => {
  const CASES: [nav: number, price: number, shares: number, weightPct: number, sqlDelta: number][] = [
    [243376052.07, 136.64500427246094, 137223, 8, 5721],
    [243376052.07, 136.64500427246094, 137223, 4, -68729],
    [243376052.07, 136.64500427246094, 137223, 12, 86939],
    [100000000, 250.5, 0, 5, 21010],
    [100000000, 250.5, 10000, 2.5, -21],
    [5000000, 13.37, 1000, 15, 64818],
  ]

  it.each(CASES)(
    'nav=%s price=%s shares=%s weight=%s%% -> %s shares',
    (nav, price, shares, weightPct, sqlDelta) => {
      const r = computeAcceptSizing(
        {
          currentShares: shares,
          currentWeight: (shares * price * 100) / nav,
          price,
          portfolioTotalValue: nav,
          asOf: '2026-12-18',
          isNewPosition: shares === 0,
          priceBasis: 'stored_close',
          priceAsOf: '2026-12-18',
          registryOk: true,
          affectedSymbols: [],
          fundingModel: 'unfunded_model',
        },
        String(weightPct),
        sqlDelta > 0 ? 'buy' : 'trim',
        'asset-x',
        { symbol: 'X', intent: 'commit' },
      )
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.computed.delta_shares).toBe(sqlDelta)
    },
  )
})
