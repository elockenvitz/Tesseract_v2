/**
 * The COMMIT path must size against the market, and may not reverse a trade.
 *
 * ── What this pins, and why it did not exist ─────────────────────────────
 *
 * `resolveAcceptSizingBasis` is the only sizing function that touches the
 * database, and it is the one the write uses:
 *
 *     acceptFromInboxToAcceptedTrade
 *       -> resolveAcceptSizingBasis      (this function)
 *       -> computeAcceptSizing
 *       -> createAcceptedTrade           shares, notional, execution price
 *
 * Every existing test in this directory exercises the PURE helpers --
 * `basisFromBook` and `computeAcceptSizing` -- because those need no client.
 * So when `basisFromBook` was corrected to read `position.mark`, nothing was
 * watching the async function beside it, and it kept calling
 * `currentBook(rows)` with no marks. `currentBook` defaults `marks` to `{}`,
 * and with no stored close to outrank it `markFor` returns the row's own
 * CARRYING price -- cost -- for the numerator AND the denominator.
 *
 * Measured on Brightwater Global Equity, NVDA, 2026-12-19:
 *
 *     basis      price     weight     "add toward 8%" resolves to
 *     carrying   186.50    10.3863%   SELL 31,528 shares   -$5,879,942
 *     market     136.645    7.7045%   BUY   5,264 shares     +$719,247
 *
 * An add, booked as a sale of six million dollars, under the analyst's name.
 *
 * These tests assert NUMBERS and DIRECTION, not labels. A test that checked
 * `priceBasis === 'stored_close'` alone would pass on a wrong share count,
 * and the share count is the thing that moves the book.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

/** The real Brightwater position, to the precision staging carries. */
const NVDA_SHARES = 137223
const NVDA_COST = 186.5
const NVDA_CLOSE = 136.645

/*
 * One synthetic line standing in for the other 19 holdings, sized so the two
 * book totals are exactly the ones measured on staging:
 *
 *     cost   246,401,838      market   243,376,052
 */
const REST_SHARES = 1000000
const REST_COST = 220.8107485
const REST_CLOSE = 224.6252152

const PORTFOLIO = 'p-brightwater'
const NVDA_ID = 'asset-nvda'
const REST_ID = 'asset-rest'
const SNAPSHOT = '2026-12-18'

/** Rows exactly as the `portfolio_holdings` select returns them. */
const HOLDINGS = [
  {
    portfolio_id: PORTFOLIO,
    asset_id: NVDA_ID,
    shares: NVDA_SHARES,
    price: NVDA_COST,
    date: SNAPSHOT,
    assets: { id: NVDA_ID, symbol: 'NVDA', current_symbol: null, asset_type: 'stock' },
  },
  {
    portfolio_id: PORTFOLIO,
    asset_id: REST_ID,
    shares: REST_SHARES,
    price: REST_COST,
    date: SNAPSHOT,
    assets: { id: REST_ID, symbol: 'REST', current_symbol: null, asset_type: 'stock' },
  },
]

/** Which closes the price authority will answer with, per test. */
let closes = new Map<string, { close: number; date: string }>()
let holdingsRows: unknown[] = HOLDINGS

/*
 * What this book declares about its funding, settable per test.
 *
 * `resolveAcceptSizingBasis` reads it when the holdings carry no cash line,
 * which this fixture's do not -- it is the real Brightwater book. Exported
 * through a mutable object because `vi.mock` is hoisted above the module
 * body, so a plain `let` would be in the temporal dead zone when the factory
 * runs.
 */
const declared: { funding_model: string | null } = { funding_model: null }

vi.mock('../../supabase', () => {
  /** A thenable that satisfies `.select().eq().order().limit()` then awaits. */
  const builder = (table: string) => {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'lte', 'gte']) b[m] = () => b
    b.limit = () => Promise.resolve({ data: holdingsRows, error: null })
    b.maybeSingle = () =>
      Promise.resolve(
        table === 'portfolios'
          ? { data: { funding_model: declared.funding_model }, error: null }
          : { data: null, error: null },
      )
    return b
  }
  return { supabase: { from: (table: string) => builder(table) } }
})

// The two leaf reads. `fetchBookMarks`, `currentBook` and `markFor` all run
// for real, so this exercises the wiring the defect lived in.
vi.mock('../../market-data/latest-closes', () => ({
  fetchLatestClosesForAssets: async () => closes,
}))
vi.mock('../../market-data/unapplied-events', () => ({
  fetchUnappliedEvents: async () => ({ ok: true, symbols: new Set<string>() }),
}))

const { resolveAcceptSizingBasis, computeAcceptSizing, basisFromBook, isRefusal } =
  await import('../accept-sizing')
const { currentBook } = await import('../../holdings/portfolio-context')

const marketCloses = () =>
  new Map([
    ['NVDA', { close: NVDA_CLOSE, date: SNAPSHOT }],
    ['REST', { close: REST_CLOSE, date: SNAPSHOT }],
  ])

beforeEach(() => {
  closes = marketCloses()
  holdingsRows = HOLDINGS
})

/*
 * Reset the declaration between tests.
 *
 * Without this the first test to set it decides every later one, and the
 * suite passes or fails by ORDER. `basisFromBook returns the commit's
 * numbers` was briefly green only because an earlier test had set
 * `cash_funded`, which is the kind of pass that hides a regression.
 */
beforeEach(() => {
  declared.funding_model = null
})

describe('the NVDA reproduction', () => {
  it('values the position at the close, not at cost', async () => {
    const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    if (isRefusal(basis)) throw new Error(`expected a basis, got: ${basis.reason}`)

    expect(basis.price).toBeCloseTo(NVDA_CLOSE, 4)
    // The exact number the asset page and the decision preparation show.
    expect(basis.currentWeight).toBeCloseTo(7.7045, 3)
    expect(basis.portfolioTotalValue).toBeCloseTo(243376052, 0)
  })

  it('does NOT report the cost-basis weight that reversed the trade', async () => {
    const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    if (isRefusal(basis)) throw new Error('expected a basis')

    // 10.3863% and 186.50 are the measured wrong values. Naming them means a
    // regression fails HERE, by name, instead of drifting quietly.
    expect(basis.currentWeight).not.toBeCloseTo(10.3863, 3)
    expect(basis.price).not.toBeCloseTo(NVDA_COST, 2)
    expect(basis.portfolioTotalValue).not.toBeCloseTo(246401838, 0)
  })

  it('sizes "add toward 8%" as a BUY of about 5,263 shares', async () => {
    /*
     * UPDATED 2026-12-19. This book holds no cash line, so the funding
     * treatment now decides the share count and has to be stated.
     *
     * Declaring it `cash_funded` keeps this assertion testing what it was
     * written to test -- that the sizing divides by the MARKET value of the
     * book (243,376,052) and not its cost (246,401,838). That is the defect
     * this file exists for, and 5,263 is still its answer.
     *
     * What 5,263 is NOT is the right number for this book as it actually
     * stands: see the two tests below.
     */
    declared.funding_model = 'cash_funded'
    const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    if (isRefusal(basis)) throw new Error('expected a basis')

    const r = computeAcceptSizing(basis, '8', 'add', NVDA_ID, { symbol: 'NVDA' })
    if (!r.ok) throw new Error(`expected sizing, got: ${r.reason}`)

    /*
     * $719,247 / 136.645 = 5,263.6 shares. The engine lot-rounds the DELTA
     * toward zero, as `accept-sizing.test.ts` pins, so the executable number
     * is 5,263 and not the 5,264 a round-half-up gives. Asserting 5,264 here
     * would be asserting that lot rounding does not happen.
     */
    expect(r.computed.delta_shares).toBeGreaterThan(0)
    expect(Math.round(r.computed.delta_shares!)).toBe(5263)
    expect(Math.round(r.computed.target_shares!)).toBe(NVDA_SHARES + 5263)
    // ~$719k bought, not ~$5.9m sold.
    expect(Math.round(r.computed.notional_value!)).toBeGreaterThan(700000)
    expect(Math.round(r.computed.notional_value!)).toBeLessThan(740000)
  })

  it('reports the provenance it actually used', async () => {
    const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    if (isRefusal(basis)) throw new Error('expected a basis')
    expect(basis.priceBasis).toBe('stored_close')
    expect(basis.priceAsOf).toBe(SNAPSHOT)
  })
})

describe('fail closed rather than substitute cost', () => {
  it('refuses to size when the authority has no close for the asset', async () => {
    // Valid book, valid NAV, no price for this instrument.
    closes = new Map([['REST', { close: REST_CLOSE, date: SNAPSHOT }]])

    const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    if (isRefusal(basis)) {
      expect(basis.reason).toMatch(/market price|cannot be sized|sized/i)
      return
    }
    /*
     * If a basis IS returned it must not be the carrying price wearing a
     * market label, and the undated book mark must be refused downstream by
     * the existing freshness policy rather than silently executed.
     */
    expect(basis.priceBasis).not.toBe('stored_close')
    const r = computeAcceptSizing(basis, '8', 'add', NVDA_ID, { symbol: 'NVDA' })
    expect(r.ok).toBe(false)
  })

  it('refuses when the portfolio cannot be valued at all', async () => {
    holdingsRows = []
    const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    expect(isRefusal(basis)).toBe(true)
  })
})

describe('an investment action may not reverse its own direction', () => {
  /** A position already ABOVE the weight an "add" is aimed at. */
  const overweight = {
    currentShares: 100000,
    currentWeight: 12,
    price: 100,
    portfolioTotalValue: 100000000,
    asOf: SNAPSHOT,
    isNewPosition: false as const,
    priceBasis: 'stored_close' as const,
    priceAsOf: SNAPSHOT,
    registryOk: true,
    affectedSymbols: [] as string[],
  }

  it('refuses an "add" that resolves to a sale', () => {
    const r = computeAcceptSizing(overweight, '8', 'add', NVDA_ID, { symbol: 'NVDA' })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toMatch(/reduction/i)
    expect(r.reason).toMatch(/revise/i)
  })

  it('refuses a "buy" that resolves to a sale', () => {
    const r = computeAcceptSizing(overweight, '8', 'buy', NVDA_ID, { symbol: 'NVDA' })
    expect(r.ok).toBe(false)
  })

  it('refuses a "trim" that resolves to a purchase', () => {
    const r = computeAcceptSizing(overweight, '20', 'trim', NVDA_ID, { symbol: 'NVDA' })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toMatch(/increase/i)
  })

  it('still allows a legitimate reduction', () => {
    const r = computeAcceptSizing(overweight, '8', 'trim', NVDA_ID, { symbol: 'NVDA' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.computed.delta_shares).toBeLessThan(0)
  })

  it('still allows a legitimate increase', () => {
    const r = computeAcceptSizing(overweight, '20', 'add', NVDA_ID, { symbol: 'NVDA' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.computed.delta_shares).toBeGreaterThan(0)
  })
})

describe('the preview and the commit agree', () => {
  it('basisFromBook over the same book returns the commit’s numbers', async () => {
    /*
     * UPDATED 2026-12-19: the treatment is declared, and the PREVIEW is told
     * it too.
     *
     * This test is the preview/commit agreement property, and the funding
     * model is now part of what has to agree. The strip gets it as a prop,
     * `resolveAcceptSizingBasis` reads it; if the two are given different
     * answers they size differently and the boundary refuses the approval.
     * Passing `unfunded_model` to both is what makes this a real check --
     * it is also what this book actually is.
     */
    declared.funding_model = 'unfunded_model'
    const commit = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    if (isRefusal(commit)) throw new Error('expected a basis')

    const book = currentBook(HOLDINGS as never, {
      closes: marketCloses(),
      now: Date.parse('2026-12-19T00:00:00Z'),
    } as never)
    const preview = basisFromBook(book, PORTFOLIO, NVDA_ID, {
      ok: true,
      affectedSymbols: new Set<string>(),
    }, 'unfunded_model')
    if (isRefusal(preview)) throw new Error(`expected a preview basis: ${preview.reason}`)

    expect(preview.price).toBeCloseTo(commit.price, 6)
    expect(preview.currentWeight).toBeCloseTo(commit.currentWeight, 6)
    expect(preview.portfolioTotalValue).toBeCloseTo(commit.portfolioTotalValue, 2)

    // And the same sizing out the other side.
    const a = computeAcceptSizing(commit, '8', 'add', NVDA_ID, { symbol: 'NVDA' })
    const b = computeAcceptSizing(preview, '8', 'add', NVDA_ID, { symbol: 'NVDA' })
    if (!a.ok || !b.ok) throw new Error('expected both to size')
    expect(a.computed.delta_shares).toBeCloseTo(b.computed.delta_shares!, 6)
    // Both on the fixed point, not one on each formula.
    expect(a.computed.delta_shares).toBe(5721)
  })
})

describe('historical cost is preserved for the things that need it', () => {
  it('leaves the carrying price on the position untouched', () => {
    const book = currentBook(HOLDINGS as never, {
      closes: marketCloses(),
      now: Date.parse('2026-12-19T00:00:00Z'),
    } as never)
    const pos = book.byKey.get(`${PORTFOLIO}:${NVDA_ID}`)!

    // `price` stays the acquisition cost, for cost-basis and unrealised P&L.
    expect(pos.price).toBeCloseTo(NVDA_COST, 4)
    // `mark` is the valuation price, and is what sizing reads.
    expect(pos.mark).toBeCloseTo(NVDA_CLOSE, 4)
    expect(pos.price).not.toBeCloseTo(pos.mark!, 2)
  })
})

/**
 * The same book, under each funding treatment it can be in.
 *
 * The fixture has no cash line -- that is the real Brightwater Global Equity
 * book, and six other production portfolios are the same. So the question
 * "8% of what?" has two different answers here and the portfolio has to say
 * which.
 */
describe('a target weight needs to know what funds it', () => {
  it('refuses while the treatment is undeclared, rather than picking one', async () => {
    // Left at null by `beforeEach`: no cash line, nothing declared.
    const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    if (isRefusal(basis)) throw new Error(`expected a basis, got: ${basis.reason}`)
    expect(basis.fundingModel).toBe('unknown')

    const r = computeAcceptSizing(basis, '8', 'add', NVDA_ID, { symbol: 'NVDA' })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toMatch(/funding treatment has not been declared/)
  })

  it('sizes a declared model book to 5,721 shares, not 5,263', async () => {
    declared.funding_model = 'unfunded_model'
    const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
    if (isRefusal(basis)) throw new Error(`expected a basis, got: ${basis.reason}`)
    expect(basis.fundingModel).toBe('unfunded_model')

    const r = computeAcceptSizing(basis, '8', 'add', NVDA_ID, { symbol: 'NVDA' })
    if (!r.ok) throw new Error(`expected sizing, got: ${r.reason}`)
    /*
     * A purchase on a book with no cash grows the book. 5,263 shares would
     * land at 7.9764% of the resulting NAV; 5,721 lands at 8%. This is the
     * number `execute_decision_trade` derives, and it refuses the other one.
     */
    expect(r.computed.delta_shares).toBe(5721)
    expect(r.computed.target_weight).toBeGreaterThan(7.999)
    expect(r.computed.target_weight).toBeLessThan(8.001)
  })

  it('still values the book at market under either treatment', async () => {
    // The market-basis fix is upstream of the funding question and must not
    // be disturbed by it: cost was 246,401,838, market is 243,376,052.
    for (const model of ['cash_funded', 'unfunded_model'] as const) {
      declared.funding_model = model
      const basis = await resolveAcceptSizingBasis(PORTFOLIO, NVDA_ID, 'NVDA')
      if (isRefusal(basis)) throw new Error('expected a basis')
      expect(basis.portfolioTotalValue).toBeCloseTo(243376052, 0)
      expect(basis.price).toBeCloseTo(NVDA_CLOSE, 4)
    }
  })
})
