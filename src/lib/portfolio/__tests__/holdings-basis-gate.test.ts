/**
 * The canonical authority values a position from a market price, and refuses
 * ONLY on a verified corporate action.
 *
 * ── The correction this file now encodes ─────────────────────────────────
 *
 * The first version of this gate refused a split-adjusted close against an
 * as-recorded share count. That is the ordinary pair -- nearly every line in
 * the product -- so the gate would have marked EVERY position in EVERY book
 * unpriced the moment the backfill labelled a cache row. Not ten positions:
 * all of them.
 *
 * It was also wrong on the merits. A position opened after the last split
 * values perfectly well at an adjusted close. "Cannot prove compatible" is
 * not "proven incompatible", and inverting that refused a population that is
 * overwhelmingly fine.
 *
 * The underlying mistake was a diagnostic one: a scan for book marks that
 * differed from the cached close by a large factor was read as a population
 * of unapplied splits. It is not. Most of that population is ordinary market
 * movement over a long holding period, plus rows where
 * `portfolio_holdings.price` EQUALS `cost` to the cent -- a cost basis in the
 * price column, which has no price basis at all.
 *
 * So the rule is now:
 *
 *   value withheld   <- a VERIFIED unapplied corporate action, or a
 *                       dividend-adjusted series that never was a quote
 *   trade withheld   <- the above, plus an unverified basis
 *   otherwise        <- quantity x market price, as the resolver intends
 *
 * ── Why this file exists in ADDITION to basis-compatibility.test.ts ──────
 *
 * That file proves the predicate decides correctly. It proved nothing about
 * whether anything ASKS it, and on 2026-12-07 a repository-wide search for
 * both of its exports returned only its own test: the predicate had zero
 * production callers for four days while being reported as a shipped gate.
 *
 * `CLAUDE.md` records this exact class ("a source regex passed while search
 * was dead"), so this file asserts BEHAVIOUR through the production entry
 * points -- `markFor` and `buildBook` -- and never imports the predicate. If
 * the call inside `markFor` is removed, these tests fail.
 */
import { describe, it, expect } from 'vitest'
import { buildBook, markFor, type HoldingRow, type BookMarks } from '../holdings'
import type { CachedClose } from '../../outcomes/current-price'

const DAY = 86_400_000
// One clock reading for the whole file. Two `Date.now()` calls a millisecond
// apart have reddened CI in this repo before.
const NOW = Date.UTC(2026, 11, 4, 16, 0, 0)
const ymd = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString().slice(0, 10)

const BOOK = 'pf-concentrated-quality'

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

const marks = (
  entries: Record<string, CachedClose>,
  unapplied: string[] = [],
): BookMarks => ({
  closes: new Map(Object.entries(entries)),
  now: NOW,
  unappliedEvents: new Set(unapplied),
})

// The real production pair, to the cent, from the measurement above.
const BKNG = row('a-bkng', 'BKNG', 546, 4985.0)
const close = (
  c: number,
  priceBasis?: CachedClose['priceBasis'],
  daysAgo = 1,
): CachedClose => ({ close: c, date: ymd(daysAgo), ...(priceBasis !== undefined ? { priceBasis } : {}) })

/*
 * ===========================================================================
 * Ordinary gains and losses are not basis incompatibilities
 * ===========================================================================
 *
 * These are the cases the first version of the gate would have failed, and
 * they are first in the file because they describe the overwhelming majority
 * of every real book.
 */
describe('a held position values from the market price, whatever it cost', () => {
  // Bought at 100, trading at 140. 1,000 shares.
  const GAINER = row('a-gain', 'GAIN', 1000, 100)

  it('values a 40% gain at the market price, without touching cost', () => {
    const mark = markFor(GAINER, 'GAIN', marks({ GAIN: close(140, 'split_adjusted') }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(140)
    expect(mark.basis.compatibility).toBe('compatible')
    expect(mark.basis.usableForValuation).toBe(true)
    expect(mark.concern).toBeNull()

    // And the book agrees: 1,000 x 140, not 1,000 x 100.
    const book = buildBook(BOOK, [GAINER], marks({ GAIN: close(140, 'split_adjusted') }))
    const pos = book.positions.find(p => p.symbol === 'GAIN')
    expect(pos?.marketValue).toBeCloseTo(140_000, 6)
    // The historical record is untouched. Cost is still cost.
    expect(pos?.avgCost).toBe(100)
    expect(book.unpricedAssetIds).toEqual([])
  })

  it('does not classify a 40% appreciation as a corporate action', () => {
    const mark = markFor(GAINER, 'GAIN', marks({ GAIN: close(140, 'split_adjusted') }), NOW)
    expect(mark.basis.code).not.toBe('unapplied_corporate_action')
    expect(mark.basis.compatibility).not.toBe('incompatible')
  })

  it('values a real loss as a loss, not as a pricing defect', () => {
    // Bought at 200, trading at 120. A 40% drawdown is a market outcome.
    const LOSER = row('a-loss', 'LOSS', 500, 200)
    const mark = markFor(LOSER, 'LOSS', marks({ LOSS: close(120, 'split_adjusted') }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(120)
    expect(mark.basis.compatibility).toBe('compatible')
    expect(mark.concern).toBeNull()
  })

  it('values the real BKNG post-split observation and does NOT restore 4,985', () => {
    /*
     * BKNG's verified 25-for-1 split took effect 2026-04-02. The carrying
     * price of 4,985.00 is a pre-split record whose adjusted equivalent is
     * 199.40; a later close of 150.50 is a 25% decline from that, not a
     * corrupt cache row. I asserted the cache was wrong here once, on the
     * grounds that the issuer "trades in the thousands" -- true before the
     * split, irrelevant after it.
     *
     * With no verified unapplied event against this position, the market
     * observation wins and the historical number stays historical.
     */
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5, 'split_adjusted') }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(150.5)
    expect(mark.price).not.toBe(4985)
  })
})

describe('markFor asks the basis gate', () => {
  it('refuses to value a VERIFIED unapplied corporate action', () => {
    /*
     * The one case worth refusing over. The registry says a verified event
     * with an effective date at or before the valuation date has not been
     * applied to this share count, so the price and the quantity describe
     * different numbers of shares and the product is wrong by the split
     * factor.
     */
    const mark = markFor(
      BKNG,
      'BKNG',
      marks({ BKNG: close(150.5, 'split_adjusted') }, ['BKNG']),
      NOW,
    )

    expect(mark.priced).toBe(false)
    expect(mark.price).toBe(0)
    expect(mark.basis.compatibility).toBe('incompatible')
    expect(mark.basis.code).toBe('unapplied_corporate_action')
    expect(mark.basis.usableForValuation).toBe(false)
    expect(mark.basis.usableForActionable).toBe(false)
    expect(mark.concern).toMatch(/corporate action/i)
  })

  it('values a position the registry does NOT flag, in the same book', () => {
    // The refusal must be per position, not per book. One flagged line must
    // not take its neighbours down, and a weight divides by the book total,
    // so this is the case where a blanket refusal would do the most damage.
    const OTHER = row('a-other', 'OTHER', 1000, 50)
    const book = buildBook(
      BOOK,
      [BKNG, OTHER],
      marks({ BKNG: close(150.5, 'split_adjusted'), OTHER: close(60, 'split_adjusted') }, ['BKNG']),
    )

    expect(book.unpricedAssetIds).toEqual(['a-bkng'])
    const other = book.positions.find(p => p.symbol === 'OTHER')
    expect(other?.marketValue).toBeCloseTo(60_000, 6)
    expect(other?.priceConcern).toBeNull()
  })

  it('does not adjust a post-split position a second time', () => {
    /*
     * Once the registry records the event as APPLIED it stops appearing in
     * `unappliedEvents`, and the position values straight through. There is
     * no second adjustment to apply and no residue of the first: this
     * authority never multiplies by a ratio, it only declines to multiply
     * price by quantity when they disagree.
     *
     * 13,650 shares is 546 x 25. At 150.50 that is $2,054,325.
     */
    const POST = row('a-bkng', 'BKNG', 546 * 25, 199.4)
    const mark = markFor(POST, 'BKNG', marks({ BKNG: close(150.5, 'split_adjusted') }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(150.5)

    const book = buildBook(BOOK, [POST], marks({ BKNG: close(150.5, 'split_adjusted') }))
    expect(book.positions.find(p => p.symbol === 'BKNG')?.marketValue).toBeCloseTo(2_054_325, 6)
  })

  it('preserves economic value across a normalized 25-for-1 split', () => {
    /*
     * The invariant that makes a split a non-event economically: quantity x
     * price is unchanged when BOTH sides are normalized together.
     *
     * 546 x 4,985.00 = 2,721,810
     * 13,650 x 199.40 = 2,721,810
     */
    const pre = buildBook(BOOK, [row('a-bkng', 'BKNG', 546, 4985)], marks({ BKNG: close(4985, 'raw') }))
    const post = buildBook(
      BOOK,
      [row('a-bkng', 'BKNG', 546 * 25, 199.4)],
      marks({ BKNG: close(199.4, 'raw') }),
    )

    const preValue = pre.positions.find(p => p.symbol === 'BKNG')?.marketValue ?? 0
    const postValue = post.positions.find(p => p.symbol === 'BKNG')?.marketValue ?? 0
    expect(preValue).toBeCloseTo(2_721_810, 4)
    expect(postValue).toBeCloseTo(2_721_810, 4)
    expect(postValue).toBeCloseTo(preValue, 4)
  })

  it('values an UNVERIFIED basis but marks it unusable for a trade', () => {
    // The two-flag rule, which is the whole reason the verdict carries two
    // booleans. Every cached row is here until the backfill runs, and rows the
    // backfill cannot verify stay here on purpose.
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5) }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(150.5)
    expect(mark.basis.compatibility).toBe('unknown')
    expect(mark.basis.code).toBe('price_basis_unknown')
    expect(mark.basis.usableForValuation).toBe(true)
    expect(mark.basis.usableForActionable).toBe(false)
  })

  it('refuses a dividend-adjusted close, which is never a quote', () => {
    const mark = markFor(
      BKNG,
      'BKNG',
      marks({ BKNG: close(150.5, 'split_and_dividend_adjusted') }),
      NOW,
    )

    expect(mark.priced).toBe(false)
    expect(mark.basis.compatibility).toBe('incompatible')
    expect(mark.basis.code).toBe('dividend_adjusted_price_is_not_a_quote')
  })

  it('prices a raw close, because raw and as-recorded are the same basis', () => {
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5, 'raw') }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(150.5)
    expect(mark.origin).toBe('stored_close')
    expect(mark.basis.compatibility).toBe('compatible')
    expect(mark.basis.code).toBe('ok')
  })

  it('values an explicitly unknown declared basis, and withholds the trade', () => {
    // An explicit `'unknown'` from the backfill means the same thing as a NULL
    // it never reached: the source could not be verified. It says so rather
    // than guessing, and the consequence is the same -- value it, do not trade
    // from it. This used to assert `priced: false`, which would have emptied
    // every book of any row the backfill could not classify.
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5, 'unknown') }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(150.5)
    expect(mark.basis.code).toBe('price_basis_unknown')
    expect(mark.basis.usableForValuation).toBe(true)
    expect(mark.basis.usableForActionable).toBe(false)
  })

  /*
   * The limit, pinned.
   *
   * Nothing declares a basis today. If this test ever flips to `priced: false`
   * the change has silently unpriced the entire product, which is the failure
   * the staged rollout exists to avoid. The verdict is still reported, so the
   * line is not pretending to be verified.
   */
  it('still values a line whose close declares NO basis, and says so', () => {
    const mark = markFor(BKNG, 'BKNG', marks({ BKNG: close(150.5) }), NOW)

    expect(mark.priced).toBe(true)
    expect(mark.price).toBe(150.5)
    expect(mark.basis.compatibility).toBe('unknown')
    expect(mark.basis.code).toBe('price_basis_unknown')
    expect(mark.basis.usableForActionable).toBe(false)
  })

  it('treats a book mark as self-consistent with its own share count', () => {
    // No close at all, so the carrying value wins. It came from the same
    // upload as `shares`, so the pair is consistent by construction.
    const mark = markFor(BKNG, 'BKNG', { now: NOW }, NOW)

    expect(mark.priced).toBe(true)
    expect(mark.origin).toBe('book_mark')
    expect(mark.basis.compatibility).toBe('compatible')
  })

  it('reports cash as compatible without inventing a local rule', () => {
    const cash = row('a-cash', 'CASH_USD', 250_000, 1)
    const mark = markFor(cash, 'CASH_USD', { now: NOW }, NOW)

    expect(mark.priced).toBe(true)
    expect(mark.basis.compatibility).toBe('compatible')
  })
})

describe('the refusal reaches the book, not just the mark', () => {
  const rows = [
    BKNG,
    row('a-msft', 'MSFT', 1000, 400),
    row('a-cash', 'CASH_USD', 100_000, 1),
  ]

  it('a VERIFIED event makes the book incomplete and names only that line', () => {
    /*
     * This case used to fire on a split-adjusted close alone, which would
     * have emptied every book. It now needs the registry to say so, and the
     * assertion that matters most is the second half: the refusal is confined
     * to the flagged line and its neighbours keep their weights.
     */
    const book = buildBook(
      BOOK,
      rows,
      marks({ BKNG: close(150.5, 'split_adjusted'), MSFT: close(472.0, 'raw') }, ['BKNG']),
    )

    expect(book.valuationComplete).toBe(false)
    expect(book.unpricedAssetIds).toEqual(['a-bkng'])

    const bkng = book.positions.find(p => p.assetId === 'a-bkng')!
    expect(bkng.marketValue).toBe(0)
    expect(bkng.basisCode).toBe('unapplied_corporate_action')
    expect(bkng.basisCompatibility).toBe('incompatible')

    // The point of refusing: the $82,544 figure never enters the denominator,
    // so MSFT's weight is a share of a book that does not contain a number
    // nobody can justify.
    const msft = book.positions.find(p => p.assetId === 'a-msft')!
    expect(msft.basisCompatibility).toBe('compatible')
    expect(msft.marketValue).toBeGreaterThan(0)
  })

  it('the SAME book values completely when the registry flags nothing', () => {
    // The control for the case above. Without it, that assertion would also
    // pass against a gate that refused every book, which is exactly the
    // defect being corrected here.
    const book = buildBook(
      BOOK,
      rows,
      marks({ BKNG: close(150.5, 'split_adjusted'), MSFT: close(472.0, 'raw') }),
    )

    expect(book.unpricedAssetIds).toEqual([])
    expect(book.valuationComplete).toBe(true)
    const bkng = book.positions.find(p => p.assetId === 'a-bkng')!
    expect(bkng.marketValue).toBeCloseTo(546 * 150.5, 6)
  })

  it('every position carries the verdict, so no surface can read a value blind', () => {
    const book = buildBook(BOOK, rows, marks({ BKNG: close(150.5), MSFT: close(472.0) }))

    for (const p of book.positions) {
      expect(typeof p.basisCode).toBe('string')
      expect(p.basisCode.length).toBeGreaterThan(0)
      expect(['compatible', 'incompatible', 'unknown']).toContain(p.basisCompatibility)
    }
  })

  it('an undeclared basis leaves every number exactly as it was', () => {
    const withBasis = buildBook(BOOK, rows, marks({ BKNG: close(150.5, 'raw'), MSFT: close(472.0, 'raw') }))
    const without = buildBook(BOOK, rows, marks({ BKNG: close(150.5), MSFT: close(472.0) }))

    expect(without.totalValue).toBeCloseTo(withBasis.totalValue, 6)
    expect(without.valuationComplete).toBe(true)
    expect(without.positions.map(p => p.weightPct)).toEqual(
      withBasis.positions.map(p => p.weightPct),
    )
  })
})
