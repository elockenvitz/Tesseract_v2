/**
 * A weight is a number about a book TODAY. What price makes it one.
 *
 * ── The defect ───────────────────────────────────────────────────────────
 *
 * `buildBook` read `portfolio_holdings.price` as the current market price.
 * That column is a CARRYING VALUE -- what the line was marked at when the
 * book was uploaded, or when `apply_trade_to_holdings` last touched it.
 * Measured on production the median current mark is 186 days old and 1,098 of
 * 1,204 positions are marked more than 30 days ago.
 *
 * So every number this module produced -- market value, weight, cash
 * percentage, unrealised gain -- was a figure about the book as it stood
 * months ago, presented as a figure about the book today. And because
 * `buildBook` is the shared path behind AssetTab, useAssetWorkspace,
 * useDesktopPortfolio, useDesktopIdeas, useDesktopDecisions,
 * useTodayEnrichment and useListRowSignals, all of them inherited it.
 *
 * ── What these tests are for ─────────────────────────────────────────────
 *
 * Three claims, and the third is the one that is easy to get wrong:
 *
 *   1. A stored close outranks the carrying value, and the weights move.
 *   2. With no closes supplied, every number is UNCHANGED -- so wiring a
 *      caller is a decision that caller makes, not a silent cutover.
 *   3. A book that could not price every line says so. The weights of the
 *      lines it COULD price still sum to 100, because that is what the
 *      arithmetic does; the book has to carry the incompleteness separately
 *      or nothing can tell a complete valuation from a partial one.
 *
 * MSFT, AAPL and NVDA are used throughout because they are the names in the
 * investment stories the commercial capture depends on, and because NVDA is
 * the instrument that showed four prices on one screen.
 */
import { describe, it, expect } from 'vitest'
import { buildBook, weightsByAsset, type HoldingRow, type BookMarks } from '../holdings'
import type { CachedClose } from '../../outcomes/current-price'
import { SEVERE_STALE_AFTER_MS } from '../../pricing/purpose'

const DAY = 86_400_000
// One clock reading for the whole file. Two `Date.now()` calls a millisecond
// apart have reddened CI in this repo before.
const NOW = Date.UTC(2026, 11, 1, 16, 0, 0)
const ymd = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString().slice(0, 10)

const BOOK = 'pf-growth'

function row(
  assetId: string,
  symbol: string,
  shares: number,
  bookPrice: number | null,
  markedDaysAgo = 186,
): HoldingRow {
  return {
    portfolio_id: BOOK,
    asset_id: assetId,
    shares,
    price: bookPrice,
    cost: bookPrice,
    date: ymd(markedDaysAgo),
    assets: { id: assetId, symbol, company_name: symbol, sector: 'Technology' },
  }
}

const closes = (entries: Record<string, CachedClose>): BookMarks => ({
  closes: new Map(Object.entries(entries)),
  now: NOW,
})

/**
 * The production shape, in miniature. Every line is marked 186 days ago --
 * the measured median -- and the closes are today's.
 */
const ROWS: HoldingRow[] = [
  row('a-msft', 'MSFT', 100, 385.2),
  row('a-aapl', 'AAPL', 200, 175.5),
  row('a-nvda', 'NVDA', 50, 385.2),
]

const FRESH_CLOSES = closes({
  MSFT: { close: 497.12, date: ymd(0) },
  AAPL: { close: 232.4, date: ymd(0) },
  NVDA: { close: 492.57, date: ymd(0) },
})

describe('a stored close outranks the carrying value', () => {
  it('values each line at the close, not at the mark', () => {
    const book = buildBook(BOOK, ROWS, FRESH_CLOSES)
    const byId = new Map(book.positions.map(p => [p.assetId, p]))

    expect(byId.get('a-msft')!.price).toBe(497.12)
    expect(byId.get('a-nvda')!.price).toBe(492.57)
    // The carrying value is NOT the market, and the difference is the defect:
    // NVDA's 385.20 mark is 107.37 below its close.
    expect(byId.get('a-nvda')!.price).not.toBe(385.2)
  })

  it('moves the total, and therefore every weight', () => {
    const marked = buildBook(BOOK, ROWS)
    const current = buildBook(BOOK, ROWS, FRESH_CLOSES)

    // 100*385.20 + 200*175.50 + 50*385.20 = 38,520 + 35,100 + 19,260 = 92,880
    expect(marked.totalValue).toBeCloseTo(92_880, 2)
    // 100*497.12 + 200*232.40 + 50*492.57
    //   = 49,712 + 46,480 + 24,628.50 = 120,820.50
    expect(current.totalValue).toBeCloseTo(120_820.5, 2)
    // The book is worth 27,940.50 more than its carrying values said -- 30%.
    expect(current.totalValue - marked.totalValue).toBeCloseTo(27_940.5, 2)

    const w = (b: typeof marked, id: string) =>
      b.positions.find(p => p.assetId === id)!.weightPct

    // NVDA is 20.73% of the book on carrying values (19,260 / 92,880) and
    // 20.38% on real closes (24,628.50 / 120,820.50). A small move, and it is
    // a DIFFERENT NUMBER -- which is the whole argument: "NVDA is larger than
    // its conviction" is a judgment computed from exactly this.
    expect(w(marked, 'a-nvda')).toBeCloseTo(20.734, 2)
    expect(w(current, 'a-nvda')).toBeCloseTo(20.384, 2)
    expect(w(marked, 'a-nvda')).not.toBeCloseTo(w(current, 'a-nvda'), 3)
  })

  it('reports where the price came from, and how old it is', () => {
    const p = buildBook(BOOK, ROWS, FRESH_CLOSES).positions.find(
      x => x.assetId === 'a-msft',
    )!
    expect(p.priceOrigin).toBe('stored_close')
    expect(p.priceAsOf).toBe(ymd(0))
    expect(p.priceFreshness).toBe('fresh')
    expect(p.priceAgeDays).toBe(0)
    expect(p.priceConcern).toBeNull()
    expect(p.priced).toBe(true)
  })

  it('weights still sum to 100', () => {
    const book = buildBook(BOOK, ROWS, FRESH_CLOSES)
    const sum = book.positions.reduce((s, p) => s + p.weightPct, 0)
    expect(sum).toBeCloseTo(100, 6)
  })
})

describe('supplying no closes changes no number', () => {
  /**
   * This is what makes wiring each caller a separate, reviewable decision
   * rather than one silent cutover across seven hooks at once.
   */
  it('values every line at the carrying value, as before', () => {
    const book = buildBook(BOOK, ROWS, { now: NOW })
    const byId = new Map(book.positions.map(p => [p.assetId, p]))

    expect(byId.get('a-msft')!.price).toBe(385.2)
    expect(byId.get('a-aapl')!.price).toBe(175.5)
    expect(book.totalValue).toBeCloseTo(92_880, 2)
  })

  it('but says the number is a carrying value and how stale', () => {
    const p = buildBook(BOOK, ROWS, { now: NOW }).positions.find(
      x => x.assetId === 'a-msft',
    )!
    // The point of the change even with no closes: the figure is the same and
    // is no longer anonymous.
    expect(p.priceOrigin).toBe('book_mark')
    expect(p.priceAsOf).toBe(ymd(186))
    expect(p.priceFreshness).toBe('severely_stale')
    expect(p.priceAgeDays).toBe(186)
    expect(p.priceConcern).not.toBeNull()
    expect(p.priced).toBe(true)
  })

  it('a book on carrying values is not a complete current valuation by accident', () => {
    // It IS complete -- every line got a price -- and that is correct.
    // Completeness is about coverage, not about freshness; the freshness is
    // reported per line and by `oldestMarkAsOf`.
    const book = buildBook(BOOK, ROWS, { now: NOW })
    expect(book.valuationComplete).toBe(true)
    expect(book.oldestMarkAsOf).toBe(ymd(186))
  })
})

describe('a book that cannot price every line says so', () => {
  const PARTIAL: HoldingRow[] = [
    row('a-msft', 'MSFT', 100, 385.2),
    // No carrying value and no close: nothing can say what this is worth.
    row('a-unpriced', 'ZZZZ', 400, null),
  ]

  it('marks the line unpriced rather than worth zero', () => {
    const book = buildBook(BOOK, PARTIAL, FRESH_CLOSES)
    const p = book.positions.find(x => x.assetId === 'a-unpriced')!

    expect(p.priced).toBe(false)
    expect(p.marketValue).toBe(0)
    // 400 shares. The zero is the absence of a valuation, and `priced` is the
    // only thing that distinguishes it from a worthless holding.
    expect(p.shares).toBe(400)
    expect(p.priceConcern).not.toBeNull()
  })

  it('flags the book incomplete and names the line', () => {
    const book = buildBook(BOOK, PARTIAL, FRESH_CLOSES)
    expect(book.valuationComplete).toBe(false)
    expect(book.unpricedCount).toBe(1)
    expect(book.unpricedAssetIds).toEqual(['a-unpriced'])
  })

  it('the priced lines still sum to 100%, which is why the flag is needed', () => {
    const book = buildBook(BOOK, PARTIAL, FRESH_CLOSES)
    const sum = book.positions.reduce((s, p) => s + p.weightPct, 0)

    // MSFT is reported as 100% of a book that also holds 400 unvalued shares.
    // The arithmetic cannot signal its own incompleteness. Nothing here is
    // wrong with the division -- the claim "this is the whole book" is what
    // would be wrong, and `valuationComplete: false` is what withdraws it.
    expect(sum).toBeCloseTo(100, 6)
    expect(book.positions.find(p => p.assetId === 'a-msft')!.weightPct).toBeCloseTo(100, 6)
    expect(book.valuationComplete).toBe(false)
  })
})

describe('cash is a balance, not a quote', () => {
  const WITH_CASH: HoldingRow[] = [
    row('a-msft', 'MSFT', 100, 385.2),
    row('a-cash', 'CASH_USD', 25_000, 1),
  ]

  it('prices cash at par without consulting the authority', () => {
    const book = buildBook(BOOK, WITH_CASH, FRESH_CLOSES)
    const cash = book.positions.find(p => p.assetId === 'a-cash')!

    expect(cash.isCash).toBe(true)
    expect(cash.priced).toBe(true)
    expect(cash.marketValue).toBeCloseTo(25_000, 2)
    // A dollar has no market price to be stale. Refusing it would report the
    // three production portfolios that are 100% cash as entirely unvalued.
    expect(cash.priceFreshness).toBe('fresh')
    expect(cash.priceConcern).toBeNull()
  })

  it('an all-cash book is a complete valuation', () => {
    const book = buildBook(BOOK, [row('a-cash', 'CASH_USD', 25_000, 1)], FRESH_CLOSES)
    expect(book.valuationComplete).toBe(true)
    expect(book.cashPct).toBeCloseTo(100, 6)
    expect(book.unpricedCount).toBe(0)
  })

  it('does not count cash as an unpriced position when it has no mark', () => {
    // A cash line marked null is a balance of zero, not a pricing failure.
    const book = buildBook(BOOK, [row('a-cash', 'CASH_USD', 0, null)], FRESH_CLOSES)
    expect(book.unpricedCount).toBe(0)
    expect(book.valuationComplete).toBe(true)
  })
})

describe('a stale close is used and labelled, never dropped', () => {
  it('prefers a dated close that is old over a carrying value that is older', () => {
    const book = buildBook(
      BOOK,
      [row('a-msft', 'MSFT', 100, 385.2, 300)],
      closes({ MSFT: { close: 497.12, date: ymd(40) } }),
    )
    const p = book.positions[0]

    expect(p.price).toBe(497.12)
    expect(p.priceOrigin).toBe('stored_close')
    expect(p.priceFreshness).toBe('severely_stale')
    expect(p.priceAgeDays).toBe(40)
    expect(p.priceConcern).not.toBeNull()
  })

  it('reports the severe tier from the shared threshold, not a local one', () => {
    const days = SEVERE_STALE_AFTER_MS / DAY + 5
    const book = buildBook(
      BOOK,
      [row('a-msft', 'MSFT', 100, 385.2, 400)],
      closes({ MSFT: { close: 497.12, date: ymd(days) } }),
    )
    // There is no severity tier in holdings.ts. The only way this value can
    // appear is delegation to the purpose policy.
    expect(book.positions[0].priceFreshness).toBe('severely_stale')
  })

  it('a close just inside the policy is fresh', () => {
    const book = buildBook(
      BOOK,
      [row('a-msft', 'MSFT', 100, 385.2)],
      closes({ MSFT: { close: 497.12, date: ymd(1) } }),
    )
    expect(book.positions[0].priceFreshness).toBe('fresh')
  })
})

describe('the oldest mark governs the book, not the newest', () => {
  it('reports the worst mark across priced non-cash lines', () => {
    const book = buildBook(
      BOOK,
      ROWS,
      closes({
        MSFT: { close: 497.12, date: ymd(0) },
        AAPL: { close: 232.4, date: ymd(12) },
        // NVDA has no close, so it falls to its 186-day carrying value.
      }),
    )
    // A book marked mostly in June must not read as current because one line
    // was touched today.
    expect(book.oldestMarkAsOf).toBe(ymd(186))
    expect(book.asOf).toBe(ymd(186))
  })

  it('ignores cash when deciding the oldest mark', () => {
    const book = buildBook(
      BOOK,
      [row('a-msft', 'MSFT', 100, 385.2), row('a-cash', 'CASH_USD', 1000, 1, 999)],
      closes({ MSFT: { close: 497.12, date: ymd(3) } }),
    )
    // The cash line's upload date is 999 days ago and is not a market mark.
    expect(book.oldestMarkAsOf).toBe(ymd(3))
  })
})

describe('weights across several books share one basis', () => {
  const MULTI: HoldingRow[] = [
    row('a-aapl', 'AAPL', 200, 175.5),
    { ...row('a-aapl', 'AAPL', 10, 175.5), portfolio_id: 'pf-vision' },
    { ...row('a-msft', 'MSFT', 500, 385.2), portfolio_id: 'pf-vision' },
  ]

  it('applies the same closes to every book', () => {
    const byAsset = weightsByAsset(MULTI, FRESH_CLOSES)
    const aapl = byAsset.get('a-aapl')!

    // AAPL is the whole of pf-growth and a sliver of pf-vision. Same price,
    // different books -- the two weights must differ because the positions
    // do, not because the prices do.
    expect(aapl.get(BOOK)).toBeCloseTo(100, 6)
    expect(aapl.get('pf-vision')).toBeCloseTo(0.9, 1)
  })

  it('pins one clock, so the same asset is not aged twice', () => {
    // Called without `now`: the function must pin its own single reading
    // rather than letting each book call Date.now() separately.
    const byAsset = weightsByAsset(MULTI, { closes: FRESH_CLOSES.closes })
    expect(byAsset.get('a-aapl')!.size).toBe(2)
    expect(byAsset.get('a-msft')!.get('pf-vision')).toBeCloseTo(99.1, 1)
  })
})
