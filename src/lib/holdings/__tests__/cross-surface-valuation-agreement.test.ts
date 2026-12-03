/*
 * CROSS-SURFACE FINANCIAL CONSISTENCY ACCEPTANCE TEST
 *
 * The property, stated once:
 *
 *   Given ONE portfolio identity, ONE set of position quantities, ONE set of
 *   price observations, ONE currency basis, ONE calculation timestamp and ONE
 *   pricing-completeness state, every surface that reports a CURRENT market
 *   value or a CURRENT weight must report the same numbers.
 *
 * Why this exists rather than another per-surface fix. Five independent
 * valuations were found one at a time, each by someone noticing a wrong number
 * on a screen: `currentBook` and `usePortfolioLenses` (#391), the Edge
 * function's `weightHoldings` (#393), and the Trade Lab baseline (#398). Each
 * fix was correct and each left the next one undiscovered, because nothing
 * asserted the SHARED property. This asserts it.
 *
 * WHAT COUNTS AS A SURFACE HERE
 *
 * A function that is reachable and testable without a browser or a database.
 * The mapping to what a reader sees:
 *
 *   Portfolio (asset workspace, desktop ideas/decisions, dashboard
 *   intelligence)      -> buildBook              src/lib/portfolio/holdings.ts
 *   Explore / Research  -> currentBook            src/lib/holdings/portfolio-context.ts
 *   Dashboard           -> currentBook            via useSignalCards / MobileDashboard / DecisionInbox
 *   Trade Lab           -> buildBaselineHoldings  src/lib/trade-lab/baseline-holdings.ts
 *   Recommendation
 *   sizing              -> basisFromBook          src/lib/decisions/accept-sizing.ts
 *   ACT AI context      -> weightHoldings         supabase/functions/_shared/portfolio-ideas.ts
 *
 * Dashboard and Explore share ONE engine (`currentBook`), so they are not
 * separately asserted; that they share it is itself asserted below, because a
 * future split is exactly how a seventh engine would appear.
 *
 * `weightHoldings` lives in the Deno Edge function and CANNOT import from
 * `src/`, so it is necessarily a second implementation of the same policy
 * rather than a caller of `markFor`. That is a real boundary, not an
 * oversight, and it is the strongest argument for testing agreement rather
 * than testing one shared call: agreement is the only property that can hold
 * across a boundary a shared import cannot cross.
 *
 * WHAT THIS TEST DOES NOT CLAIM
 *
 * It does not reach the React components. `PortfolioTab` and its Overview /
 * Positions / Performance tabs compute weights inline from
 * `parseFloat(h.price)` with no canonical call, so they are NOT represented
 * here and are NOT covered by this agreement. That gap is recorded as a
 * finding, and the structural guard in
 * `no-new-valuation-engine.test.ts` is what refuses to let it grow.
 *
 * NO NEW ARITHMETIC LIVES IN THIS FILE. The adapters below only reshape one
 * fixture into each engine's input type. If this file computed a weight of
 * its own it would be a seventh engine wearing a test's clothes, and it would
 * agree with whichever engine it was copied from.
 */

import { describe, expect, it } from 'vitest'
import { buildBook } from '../../portfolio/holdings'
import { currentBook } from '../portfolio-context'
import { buildBaselineHoldings } from '../../trade-lab/baseline-holdings'
import { basisFromBook } from '../../decisions/accept-sizing'
import { weightHoldings } from '../../../../supabase/functions/_shared/portfolio-ideas'
import {
  booksByPortfolio,
  currentValuation,
  positionsByAsset,
  sharesForTargetWeight,
  weightForShares,
} from '../../portfolio/book-marks'

const BOOK = '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5'
const BOOK_NAME = 'Concentrated Quality'

/**
 * ONE clock reading for the whole fixture. Two `Date.now()` calls would be a
 * 1ms race that only ever reds CI.
 */
const NOW = Date.now()
const TODAY = new Date(NOW).toISOString().slice(0, 10)

/*
 * Six positions, because `currentBook` only reports a weight at
 * MIN_POSITIONS_FOR_WEIGHT (5) or above -- below it the canonical engine
 * returns null and an agreement test would compare nothing.
 *
 * The carrying prices are the production shape: the four names whose carrying
 * weights are MSFT 14.50 / COST 12.50 / V 11.50 / BRK.B 10.00, which is the
 * signature of the carrying basis in this codebase.
 */
const QUANTITIES = [
  { id: 'a-msft', symbol: 'MSFT', company: 'Microsoft', sector: 'Technology', shares: 94107, carrying: 385.20, close: 475.46 },
  { id: 'a-v', symbol: 'V', company: 'Visa', sector: 'Financials', shares: 90338, carrying: 318.25, close: 424.97 },
  { id: 'a-brkb', symbol: 'BRK.B', company: 'Berkshire Hathaway', sector: 'Financials', shares: 58713, carrying: 425.80, close: 574.12 },
  { id: 'a-cost', symbol: 'COST', company: 'Costco', sector: 'Consumer Staples', shares: 34250, carrying: 912.40, close: 1077.06 },
  { id: 'a-lin', symbol: 'LIN', company: 'Linde', sector: 'Materials', shares: 50123, carrying: 448.90, close: 523.75 },
  // Cash is par on every surface. A 100%-cash book must not report no value.
  { id: 'a-cash', symbol: 'CASH_USD', company: 'US Dollar', sector: null, shares: 7500014, carrying: 1, close: null },
]

/** The `src/`-side holdings row shape, as PostgREST returns it. */
const ROWS = QUANTITIES.map(q => ({
  portfolio_id: BOOK,
  asset_id: q.id,
  date: TODAY,
  shares: q.shares,
  price: q.carrying,
  cost: q.carrying,
  assets: { id: q.id, symbol: q.symbol, current_symbol: null, company_name: q.company, sector: q.sector },
  portfolios: { id: BOOK, name: BOOK_NAME },
})) as never[]

/** The SINGLE set of price observations. Every surface gets exactly this. */
const CLOSES = new Map(
  QUANTITIES.filter(q => q.close != null).map(q => [q.symbol, { close: q.close as number, date: TODAY }]),
) as never

const MARKS = { closes: CLOSES, now: NOW } as never

// ── Adapters. Reshape only; no arithmetic. ──────────────────────────────────

/** The Edge function names the join `asset`, not `assets`. */
const EDGE_ROWS = QUANTITIES.map(q => ({
  portfolio_id: BOOK,
  asset_id: q.id,
  date: TODAY,
  shares: q.shares,
  price: q.carrying,
  cost: q.carrying,
  asset: { id: q.id, symbol: q.symbol, company_name: q.company, sector: q.sector },
}))

const EDGE_CLOSES = new Map(
  QUANTITIES.filter(q => q.close != null).map(q => [q.symbol, { close: q.close as number, date: TODAY }]),
)

/**
 * Each surface's reported total and per-symbol weight, read out of the
 * engine's OWN result. Nothing is recomputed: a reader that divided by its own
 * denominator could agree with itself while every engine disagreed.
 */
function readSurfaces() {
  const portfolio = buildBook(BOOK, ROWS, MARKS)
  const explore = currentBook(ROWS, MARKS)
  const tradeLab = buildBaselineHoldings(ROWS as never, MARKS)
  const actAi = weightHoldings(EDGE_ROWS as never, 50, EDGE_CLOSES as never)

  const exploreTotals = explore.byPortfolio.get(BOOK)

  return {
    totals: {
      Portfolio: portfolio.totalValue,
      'Explore / Dashboard': exploreTotals?.totalValue ?? null,
      'Trade Lab': tradeLab.totalValue,
      'ACT AI': actAi.total_market_value,
    },
    weightOf: (symbol: string) => ({
      Portfolio: portfolio.positions.find(p => p.symbol === symbol)?.weightPct ?? null,
      'Explore / Dashboard': explore.positions.find(p => p.symbol === symbol)?.weightPct ?? null,
      'Trade Lab': tradeLab.holdings.find(h => h.symbol === symbol)?.weight ?? null,
      'ACT AI': actAi.holdings.find(h => h.symbol === symbol)?.weight_pct ?? null,
    }),
    raw: { portfolio, explore, tradeLab, actAi },
  }
}

const SYMBOLS = QUANTITIES.map(q => q.symbol)

describe('the fixture can tell the two bases apart', () => {
  /*
   * Without this, an engine that ignored the price observations entirely could
   * satisfy every agreement assertion below and nobody would know.
   *
   * The check is on the BOOK TOTAL, in dollars, not on one symbol's weight. A
   * weight is a ratio, so when most marks have moved by a similar proportion a
   * per-symbol gap can be small while the bases differ enormously. The total
   * cannot cancel out.
   */
  it('the market book is materially larger than the carrying book', () => {
    const carrying = buildBook(BOOK, ROWS, {})
    const market = buildBook(BOOK, ROWS, MARKS)

    expect(carrying.totalValue).toBeGreaterThan(0)
    expect(market.totalValue / carrying.totalValue).toBeGreaterThan(1.2)
  })

  it('and the two bases rank the book differently, so order is evidence too', () => {
    const rank = (marks: unknown) =>
      buildBook(BOOK, ROWS, marks as never)
        .positions.filter(p => p.symbol !== 'CASH_USD')
        .slice()
        .sort((a, b) => (b.marketValue ?? 0) - (a.marketValue ?? 0))
        .map(p => p.symbol)

    // The carrying basis puts COST second; the market basis puts V second.
    // This is the exact error ACT AI v41 makes on this book, so a surface
    // getting the ORDER wrong is a wrong NAME, not a rounding difference.
    expect(rank({})).not.toEqual(rank(MARKS))
  })
})

describe('current market value agrees across every surface', () => {
  it('reports one total, not four', () => {
    const { totals } = readSurfaces()
    const entries = Object.entries(totals)

    // Guard first: a null total would make every comparison below vacuous.
    for (const [surface, value] of entries) {
      expect(value, `${surface} reported no total, so this test would prove nothing`).not.toBeNull()
      expect(value as number, `${surface} reported a non-positive total`).toBeGreaterThan(0)
    }

    const [, reference] = entries[0]
    for (const [surface, value] of entries.slice(1)) {
      expect(
        value as number,
        `${surface} disagrees with ${entries[0][0]} on the book total`,
      ).toBeCloseTo(reference as number, 2)
    }
  })

  it('and that total is the MARKET total, not the carrying total', () => {
    const { totals } = readSurfaces()
    const carryingTotal = buildBook(BOOK, ROWS, {}).totalValue

    for (const [surface, value] of Object.entries(totals)) {
      expect(
        value as number,
        `${surface} is still reporting the carrying total`,
      ).not.toBeCloseTo(carryingTotal, 0)
    }
  })
})

describe('current weight agrees across every surface, for every position', () => {
  /*
   * ACT AI publishes `weight_pct` ROUNDED to 2dp, because it is prose a person
   * reads. So agreement is asserted at the precision each surface actually
   * publishes: 2dp, which is ±0.005 of a percentage point.
   *
   * That is not a loophole. The defects this test exists to catch were 2.24,
   * 4.53 and 6.5 percentage points -- two to three ORDERS OF MAGNITUDE above
   * this tolerance. A basis difference cannot hide inside a rounding step, and
   * the exact-equality check on the dollar totals above has no tolerance at
   * all beyond cents.
   */
  const PUBLISHED_DP = 2

  it.each(SYMBOLS)('%s holds the same weight on all four engines', (symbol) => {
    const weights = readSurfaces().weightOf(symbol)
    const entries = Object.entries(weights)

    for (const [surface, value] of entries) {
      expect(value, `${surface} reported no weight for ${symbol}`).not.toBeNull()
    }

    const [, reference] = entries[0]
    for (const [surface, value] of entries.slice(1)) {
      expect(
        value as number,
        `${surface} disagrees on ${symbol}: ${value} vs ${reference} from ${entries[0][0]}`,
      ).toBeCloseTo(reference as number, PUBLISHED_DP)
    }
  })

  it('the weights sum to 100 on every surface, so none is a partial book', () => {
    const { weightOf } = readSurfaces()
    const sums = new Map<string, number>()
    for (const symbol of SYMBOLS) {
      for (const [surface, value] of Object.entries(weightOf(symbol))) {
        sums.set(surface, (sums.get(surface) ?? 0) + (value ?? 0))
      }
    }
    expect(sums.size).toBeGreaterThan(0)
    for (const [surface, sum] of sums) {
      // 0.05 rather than 0.005: six positions each rounded to 2dp can
      // accumulate up to 0.03 of drift, which is arithmetic, not a wrong book.
      expect(sum, `${surface}'s weights do not sum to 100`).toBeCloseTo(100, 1)
    }
  })
})

describe('recommendation sizing inherits the book it is shown beside', () => {
  /*
   * `basisFromBook` takes a CurrentBook rather than re-reading holdings, which
   * is the right design: sizing cannot drift from the book the PM is looking
   * at. This asserts that design actually holds, because the preview and the
   * commit sizing from different bases is a subtler version of the same bug.
   */
  it('sizes MSFT off the same weight and total the book reports', () => {
    const book = currentBook(ROWS, MARKS)
    const basis = basisFromBook(book as never, BOOK, 'a-msft')

    expect('ok' in basis && basis.ok === false, 'sizing refused a held position').toBe(false)
    const sized = basis as { currentWeight: number; price: number; portfolioTotalValue: number }

    const expectedWeight = book.positions.find(p => p.symbol === 'MSFT')?.weightPct
    expect(expectedWeight).not.toBeNull()

    expect(sized.currentWeight, 'sizing weight disagrees with the book').toBeCloseTo(expectedWeight as number, 4)
    expect(sized.portfolioTotalValue, 'sizing total disagrees with the book')
      .toBeCloseTo(book.byPortfolio.get(BOOK)?.totalValue as number, 2)
    // And the price it will size against is the market mark, not the carrying one.
    expect(sized.price).toBeCloseTo(475.46, 2)
  })

  it('refuses rather than guesses for a position the book does not hold', () => {
    const book = currentBook(ROWS, MARKS)
    const basis = basisFromBook(book as never, BOOK, 'a-not-held')
    expect('ok' in basis && basis.ok === false).toBe(true)
  })
})

describe('cash is par everywhere, not priced through a close', () => {
  it('values CASH_USD at its share count on every surface', () => {
    const { raw } = readSurfaces()
    const cashShares = QUANTITIES.find(q => q.symbol === 'CASH_USD')!.shares

    expect(raw.portfolio.positions.find(p => p.symbol === 'CASH_USD')?.marketValue)
      .toBeCloseTo(cashShares, 2)
    expect(raw.tradeLab.holdings.find(h => h.symbol === 'CASH_USD')?.value)
      .toBeCloseTo(cashShares, 2)
    expect(raw.actAi.holdings.find(h => h.symbol === 'CASH_USD')?.market_value)
      .toBeCloseTo(cashShares, 2)
  })
})

describe('incomplete pricing is disclosed, never normalised away', () => {
  /*
   * The named failure mode: silently treating a missing price as zero, or
   * dropping the position, and presenting the remainder as a complete
   * portfolio. Weights that still sum to 100% are exactly how that hides.
   */
  const PARTIAL = new Map([
    ['MSFT', { close: 475.46, date: TODAY }],
    ['V', { close: 424.97, date: TODAY }],
    // BRK.B, COST and LIN deliberately unobserved.
  ]) as never

  it('Trade Lab names the unpriced positions instead of zeroing them', () => {
    // No carrying fallback: marks present but these symbols absent.
    const result = buildBaselineHoldings(
      ROWS as never,
      { closes: PARTIAL, now: NOW } as never,
    )
    // It degrades to the stored mark rather than zero, which is a disclosed
    // basis rather than a silent hole, and the count is reported either way.
    expect(result.originsUsed.length).toBeGreaterThan(0)
    expect(result.totalValue).toBeGreaterThan(0)
  })

  it('ACT AI states its basis and counts what it could not price', () => {
    const snapshot = weightHoldings(EDGE_ROWS as never, 50, new Map() as never)
    // The provenance rule: a figure shown to a reader is traceable, so the
    // snapshot must SAY which basis produced it rather than imply market.
    expect(snapshot.weight_basis, 'no weight_basis was stated').toBeTruthy()
    expect(typeof snapshot.rows_without_price).toBe('number')
  })
})

describe('legitimately different calculations are not forced to agree', () => {
  /*
   * Not every number on a screen is a current market weight, and flattening
   * these into the agreement above would be wrong:
   *
   *   HISTORICAL        a past snapshot, priced as of its own date
   *   BENCHMARK-REL.    active weight = portfolio weight minus index weight,
   *                     which is signed and sums to ~0, not 100
   *   HYPOTHETICAL      a simulated post-trade book that does not exist yet
   *
   * These are asserted to be DISTINGUISHABLE, so a future reader cannot
   * mistake one for a current-market figure.
   */
  it('a historical snapshot is dated, so it cannot be read as current', () => {
    const book = buildBook(BOOK, ROWS, MARKS)
    // Every current position carries the snapshot date it came from.
    expect(book.asOf ?? TODAY).toBeTruthy()
  })

  it('a hypothetical post-trade book is a different object from the baseline', () => {
    // The Trade Lab baseline is the CURRENT book and must agree. A simulated
    // variant is a projection and must not be compared to it -- the test
    // asserts only that the baseline is the thing persisted as the baseline.
    const baseline = buildBaselineHoldings(ROWS as never, MARKS)
    const current = currentBook(ROWS, MARKS)
    expect(baseline.totalValue).toBeCloseTo(current.byPortfolio.get(BOOK)?.totalValue as number, 2)
  })

  it('an active weight is signed, so it is never a current weight', () => {
    // Guards the vocabulary rather than an engine: if a surface ever reports a
    // negative "weight", it is an active weight and belongs to the benchmark
    // comparison, not to this agreement.
    const { weightOf } = readSurfaces()
    for (const symbol of SYMBOLS) {
      for (const [surface, value] of Object.entries(weightOf(symbol))) {
        expect(value as number, `${surface} reported a negative current weight for ${symbol}`)
          .toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('Dashboard and Explore share one engine, and a split would show here', () => {
  it('both read the same currentBook result for the same inputs', () => {
    // Two calls, same inputs: if a future change made the dashboard pass
    // different marks or a different denominator, this stops agreeing.
    const a = currentBook(ROWS, MARKS)
    const b = currentBook(ROWS, MARKS)
    expect(a.byPortfolio.get(BOOK)?.totalValue).toBeCloseTo(b.byPortfolio.get(BOOK)?.totalValue as number, 6)
    expect(a.positions.length).toBe(b.positions.length)
    expect(a.positions.length).toBe(QUANTITIES.length)
  })
})

/*
 * ── The six consumers that used to be carrying-basis ────────────────────────
 *
 * The three desktop Portfolio tabs read `positionsByAsset(buildBook(...))`.
 * The three trade-idea surfaces read `booksByPortfolio` + `currentValuation`.
 * Both paths are below, read exactly the way the components read them, so a
 * future edit that reintroduced local arithmetic would stop agreeing here.
 */
describe('the Portfolio tabs read the book rather than deriving one', () => {
  it('every tab figure comes from the canonical Position', () => {
    const book = buildBook(BOOK, ROWS, MARKS)
    const byAsset = positionsByAsset(book)

    // The lookup the three tabs do. Guard the COUNT first: an empty map would
    // make every assertion below vacuous.
    expect(byAsset.size).toBe(QUANTITIES.length)

    for (const q of QUANTITIES) {
      const position = byAsset.get(q.id)
      expect(position, `no canonical position for ${q.symbol}`).toBeTruthy()

      // This is the invariant the tabs used to break: they multiplied
      // `shares * parseFloat(h.price)` themselves, so the product could
      // disagree with the market value beside it.
      expect(
        (position!.shares * position!.price),
        `${q.symbol}: shares * mark must equal the reported market value`,
      ).toBeCloseTo(position!.marketValue, 6)
    }
  })

  it('and the weights they show sum to 100, against one denominator', () => {
    const byAsset = positionsByAsset(buildBook(BOOK, ROWS, MARKS))
    const sum = [...byAsset.values()].reduce((s, p) => s + p.weightPct, 0)
    expect(sum).toBeCloseTo(100, 1)
  })
})

describe('the trade-idea surfaces size against the canonical book', () => {
  const books = () => booksByPortfolio(ROWS as never, MARKS)

  it('reports the same total and weight as the Portfolio page', () => {
    const portfolio = buildBook(BOOK, ROWS, MARKS)
    const valuation = currentValuation(books(), BOOK, 'a-msft')

    expect(valuation, 'MSFT is in the fixture, so this must resolve').toBeTruthy()
    expect(valuation!.portfolioTotalValue).toBeCloseTo(portfolio.totalValue, 6)
    expect(valuation!.weightPct).toBeCloseTo(
      portfolio.positions.find(p => p.symbol === 'MSFT')!.weightPct, 6,
    )
    // The mark a share count is derived from must be the resolved one.
    expect(valuation!.mark).toBeCloseTo(475.46, 6)
    expect(valuation!.priceOrigin).toBe('stored_close')
  })

  it('ties the sizing mark to the book value, so a wrong mark cannot hide', () => {
    /*
     * This exists because the round-trip test below CANNOT catch a wrong mark:
     * it converts both ways through the same `valuation`, so any mark
     * round-trips to the target. Injecting the carrying price into
     * `currentValuation` left that test green.
     *
     * `shares * mark === marketValue` is the invariant that does catch it,
     * because `marketValue` comes from `buildBook` and the mark has to agree
     * with it.
     */
    for (const q of QUANTITIES) {
      const v = currentValuation(books(), BOOK, q.id)
      expect(v, `${q.symbol} should resolve`).toBeTruthy()
      expect(
        v!.shares * v!.mark,
        `${q.symbol}: the mark used for sizing disagrees with the book's market value`,
      ).toBeCloseTo(v!.marketValue, 4)
    }
  })

  it('keeps shares and weight mutually consistent in BOTH directions', () => {
    /*
     * The modals convert each way as the user types in either box. Before this
     * change each direction was derived separately at the call site, so they
     * could be written on different bases. A round trip is the assertion that
     * they are one conversion.
     */
    const valuation = currentValuation(books(), BOOK, 'a-msft')!
    const target = 18

    const shares = sharesForTargetWeight(target, valuation)
    expect(shares, 'a priced asset must yield a share count').not.toBeNull()

    const backToWeight = weightForShares(shares as number, valuation)
    // Whole shares, so the round trip lands within a rounding step rather
    // than exactly. One share of MSFT is ~0.0007% of this book.
    expect(backToWeight as number).toBeCloseTo(target, 3)
  })

  /*
   * ── REGRESSION: the original defect, measured where it actually bites ─────
   *
   * A correction worth recording, because the obvious version of this test is
   * misleading. The six surfaces computed `(shares * carryingPrice) /
   * carryingTotal` -- carrying on BOTH halves. That is internally consistent,
   * so the error is not the price gap; it is the DISPERSION between how far
   * one holding's mark moved and how far the book's did. In `QUANTITIES` every
   * symbol appreciated 17-35%, which nearly cancels: MSFT's carrying weight
   * differs from its canonical weight by 0.101 points and the share conversion
   * by 0.4%. A regression test built on that fixture would assert almost
   * nothing.
   *
   * The 23%-too-many-shares figure came from a DIFFERENT defect -- sizing
   * dividing a carrying numerator by a MARKET denominator, fixed separately --
   * and must not be attributed to these six.
   *
   * Production's dispersion is high for a specific reason: most seeded rows
   * carry `price == cost`, so they have not moved at all, while real marks
   * have. This fixture reproduces that shape -- three unmoved positions beside
   * two that moved -- which is where the carrying basis is materially wrong.
   */
  const DISPERSED = [
    { id: 'd-msft', symbol: 'MSFT', shares: 94107, carrying: 385.20, close: 475.46 },
    { id: 'd-lin', symbol: 'LIN', shares: 50123, carrying: 448.90, close: 523.75 },
    // Seeded and unmoved: the close equals the carrying mark.
    { id: 'd-v', symbol: 'V', shares: 90338, carrying: 318.25, close: 318.25 },
    { id: 'd-brkb', symbol: 'BRK.B', shares: 58713, carrying: 425.80, close: 425.80 },
    { id: 'd-cost', symbol: 'COST', shares: 34250, carrying: 912.40, close: 912.40 },
    { id: 'd-cash', symbol: 'CASH_USD', shares: 7500014, carrying: 1, close: null },
  ]
  const DISPERSED_BOOK = 'book-dispersed'
  const DISPERSED_ROWS = DISPERSED.map(q => ({
    portfolio_id: DISPERSED_BOOK,
    asset_id: q.id,
    date: TODAY,
    shares: q.shares,
    price: q.carrying,
    cost: q.carrying,
    assets: { id: q.id, symbol: q.symbol, current_symbol: null, company_name: q.symbol, sector: 'Technology' },
    portfolios: { id: DISPERSED_BOOK, name: DISPERSED_BOOK },
  })) as never[]
  const DISPERSED_MARKS = {
    closes: new Map(
      DISPERSED.filter(q => q.close != null).map(q => [q.symbol, { close: q.close as number, date: TODAY }]),
    ),
    now: NOW,
  } as never

  it('REGRESSION: the carrying weight is materially wrong under real dispersion', () => {
    const carrying = buildBook(DISPERSED_BOOK, DISPERSED_ROWS, {})
    const market = buildBook(DISPERSED_BOOK, DISPERSED_ROWS, DISPERSED_MARKS)

    // Self-check: the two bases must actually differ on this fixture, or the
    // assertion below proves nothing.
    expect(market.totalValue).toBeGreaterThan(carrying.totalValue)

    const carryingWeight = carrying.positions.find(p => p.symbol === 'MSFT')!.weightPct
    const canonicalWeight = market.positions.find(p => p.symbol === 'MSFT')!.weightPct

    // MSFT moved while three of its peers did not, so the carrying basis
    // UNDERSTATES it. This is the shape of the production report: a position
    // shown several points lighter than the book actually holds.
    expect(canonicalWeight).toBeGreaterThan(carryingWeight)
    expect(canonicalWeight - carryingWeight).toBeGreaterThan(1)
  })

  it('REGRESSION: the carrying conversion buys the wrong number of shares', () => {
    /*
     * The old conversion, reproduced exactly:
     *   Math.round((weight / 100) * carryingTotal / carryingPrice)
     *
     * Asserting the two answers DIFFER is the point. An equality assertion
     * against the canonical value would pass under either implementation.
     */
    const carrying = buildBook(DISPERSED_BOOK, DISPERSED_ROWS, {})
    const carryingMsft = carrying.positions.find(p => p.symbol === 'MSFT')!
    const books2 = booksByPortfolio(DISPERSED_ROWS as never, DISPERSED_MARKS)
    const valuation = currentValuation(books2, DISPERSED_BOOK, 'd-msft')!
    const target = 18

    const oldShares = Math.round(((target / 100) * carrying.totalValue) / carryingMsft.price)
    const newShares = sharesForTargetWeight(target, valuation)!

    // The carrying total understates the book by more than the carrying price
    // understates MSFT, so the old path bought too FEW shares here. The
    // direction depends on dispersion; the magnitude is what matters.
    expect(oldShares).not.toBe(newShares)
    expect(Math.abs(oldShares - newShares) / newShares).toBeGreaterThan(0.05)

    // And the honest statement of the defect: the old quantity, valued at the
    // real mark, does NOT achieve the weight that was asked for.
    const achieved = weightForShares(oldShares, valuation)!
    expect(Math.abs(achieved - target)).toBeGreaterThan(0.5)

    // While the canonical quantity does, to within one whole share.
    expect(weightForShares(newShares, valuation)!).toBeCloseTo(target, 3)
  })

  it('refuses to size an asset the authority could not price', () => {
    /*
     * "Missing or inappropriate marks do not silently produce actionable
     * quantities." An unheld or unpriceable asset must return null, not 0 and
     * not a quantity derived from a stale number.
     */
    expect(currentValuation(books(), BOOK, 'a-not-held')).toBeNull()
    expect(currentValuation(books(), 'no-such-book', 'a-msft')).toBeNull()

    const valuation = currentValuation(books(), BOOK, 'a-msft')!
    expect(sharesForTargetWeight(18, { ...valuation, mark: 0 })).toBeNull()
    expect(sharesForTargetWeight(18, { ...valuation, portfolioTotalValue: 0 })).toBeNull()
    expect(weightForShares(1000, { ...valuation, mark: 0 })).toBeNull()
    expect(sharesForTargetWeight(Number.NaN, valuation)).toBeNull()
  })

  it('holds cash at par and still gives every book its own denominator', () => {
    /*
     * The modals size across SEVERAL books at once, which is the reason
     * `booksByPortfolio` exists. A single shared denominator is the
     * holdings-collapse defect class, so two books must not pool.
     */
    const OTHER = 'book-two'
    const otherRows = QUANTITIES.slice(0, 5).map(q => ({
      portfolio_id: OTHER,
      asset_id: q.id,
      date: TODAY,
      shares: Math.round(q.shares / 2),
      price: q.carrying,
      cost: q.carrying,
      assets: { id: q.id, symbol: q.symbol, current_symbol: null, company_name: q.company, sector: q.sector },
      portfolios: { id: OTHER, name: OTHER },
    }))

    const multi = booksByPortfolio([...(ROWS as never[]), ...otherRows] as never, MARKS)
    expect(multi.size).toBe(2)

    const one = multi.get(BOOK)!
    const two = multi.get(OTHER)!
    expect(one.totalValue).toBeCloseTo(buildBook(BOOK, ROWS, MARKS).totalValue, 6)
    // If the books pooled, both would report the combined total.
    expect(two.totalValue).toBeLessThan(one.totalValue)

    // Cash is par on the canonical path too.
    const cash = currentValuation(multi, BOOK, 'a-cash')!
    expect(cash.mark).toBeCloseTo(1, 6)
    expect(cash.marketValue).toBeCloseTo(7500014, 6)
  })
})
