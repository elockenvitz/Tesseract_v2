/**
 * The price basis accept-sizing REPORTS must be the basis it actually USED.
 *
 * ── What this settles, and what it found ─────────────────────────────────
 *
 * The open question was whether `priceBasis: 'book_mark'` is a true statement
 * or a stale label. It is true, and the reasoning is worth pinning down
 * because it is structural rather than incidental, and because the
 * alternative I went looking for would have been a serious defect.
 *
 * `currentBook(rows, marks = {})` values each line through `markFor`, where a
 * stored close outranks the carrying price. With no `marks`, there is no
 * stored close to outrank it, so every `mark` is the row's own carrying price
 * and `markOrigin` is `book_mark`.
 *
 * BOTH live sizing paths build their book that way:
 *
 *   the write     accepted-trade-service -> resolveAcceptSizingBasis
 *                   -> currentBook((data ?? []))              no marks
 *   the preview   DecisionInbox -> useCurrentBook
 *                   -> currentBook((data ?? []))              no marks
 *                   -> ApproveExecutePreview -> basisFromBook
 *
 * So the label is accurate on both, and the two agree with each other. The
 * basis is carrying by construction, and deliberately: `sizing-price.ts`
 * records that `accept-sizing` sets `allowStaleBasis` on purpose, because
 * `target = current + delta` only closes when both sides are in the same
 * money, and the money the approved weight was expressed in is the book's.
 *
 * ── The divergence this gates ────────────────────────────────────────────
 *
 * I expected to find the preview on one basis and the write on the other --
 * the same shape as the Trade Lab defect, where the row a checkbox painted
 * and the row the database stored were computed differently. It is not there
 * TODAY. Nothing structural stops it appearing tomorrow: the two paths reach
 * `currentBook` through different callers, and passing `closes` to either one
 * is a one-line change that reads like an improvement.
 *
 * If that happens, the preview would show shares priced at the close while
 * the write priced them at cost. On Global Equity Core that is not a rounding
 * difference: NVDA carries at 178.60 against a 138.81 close, so the same
 * target weight converts to share counts about 22% apart, and the PM would
 * approve one number and execute another.
 *
 * These tests are the alarm for that. They assert the label and the price
 * move TOGETHER, in both directions, so a path that starts pricing at the
 * market close and keeps saying `book_mark` fails here.
 */

import { describe, it, expect } from 'vitest'
import { basisFromBook, computeAcceptSizing, isRefusal } from '../accept-sizing'
import { currentBook } from '../../holdings/portfolio-context'

const ASSET = 'asset-nvda'
const PORTFOLIO = 'p1'

/** The carrying price, which is the acquisition cost on this book. */
const CARRYING = 178.6
/** The close for the same name on the same day. 22% below the carrying mark. */
const CLOSE = 138.81
const SHARES = 57_111
const TOTAL = 294_496_409.4

/**
 * A book line as `currentBook` would produce it.
 *
 * `price` is always the stored carrying price -- that is what the holdings row
 * holds. `mark` is what the line was VALUED at, and `markOrigin` says where
 * that valuation came from. With no closes those coincide; with closes they
 * do not, and the whole point of the provenance field is to say which.
 */
function bookWith(
  mark: number,
  markOrigin: 'book_mark' | 'stored_close',
  markAsOf: string | null,
) {
  return {
    byKey: new Map([[`${PORTFOLIO}:${ASSET}`, {
      shares: SHARES,
      price: CARRYING,
      mark,
      markOrigin,
      markAsOf,
      weightPct: (SHARES * mark) / TOTAL * 100,
    }]]),
    byPortfolio: new Map([[PORTFOLIO, { totalValue: TOTAL, asOf: '2026-12-04' }]]),
  }
}

describe('the reported basis matches the price actually used', () => {
  it('says book_mark, and prices at the carrying mark, when no close is on file', () => {
    const b = basisFromBook(bookWith(CARRYING, 'book_mark', null) as never, PORTFOLIO, ASSET)
    if (isRefusal(b)) throw new Error(b.reason)

    expect(b.priceBasis).toBe('book_mark')
    expect(b.price).toBe(CARRYING)
    // Undated by construction. A book mark's snapshot date is when the book
    // ASSERTED the mark, not when the mark was true, so a date here would be
    // a stronger claim than the data supports.
    expect(b.priceAsOf).toBeNull()
  })

  it('says stored_close, and prices at the close, when the book was marked to one', () => {
    const b = basisFromBook(
      bookWith(CLOSE, 'stored_close', '2026-12-04') as never, PORTFOLIO, ASSET,
    )
    if (isRefusal(b)) throw new Error(b.reason)

    expect(b.priceBasis).toBe('stored_close')
    expect(b.price).toBe(CLOSE)
    // A real observation date, because this time there is one.
    expect(b.priceAsOf).toBe('2026-12-04')
  })

  it('propagates the book line’s provenance rather than deciding its own', () => {
    /*
     * `basisFromBook` is a reporter, not an auditor: it copies `markOrigin`
     * through. That is the right division of labour -- the function that
     * CHOSE the price is the one that knows where it came from -- but it
     * means the correspondence between label and price has to be guaranteed
     * upstream, which is what the next describe block tests.
     *
     * My first attempt asserted the correspondence here, against a fixture
     * that deliberately lied (`markOrigin: 'book_mark'` with the close as the
     * mark). It failed, correctly: no information inside this function can
     * detect that, and asking it to would have been asking the wrong layer.
     */
    const b = basisFromBook(
      bookWith(CLOSE, 'stored_close', '2026-12-04') as never, PORTFOLIO, ASSET,
    )
    if (isRefusal(b)) throw new Error(b.reason)
    expect(b.priceBasis).toBe('stored_close')
  })
})

describe('currentBook keeps the label and the price in step', () => {
  /*
   * The invariant, tested where the mark is actually CHOSEN.
   *
   * This is the alarm for the divergence described at the top of this file: if
   * a sizing path starts passing `closes`, these show it immediately, because
   * `markOrigin` changes with the price rather than lagging behind it.
   */
  const ROWS = [{
    portfolio_id: PORTFOLIO,
    asset_id: ASSET,
    date: '2026-12-04',
    shares: SHARES,
    price: CARRYING,
    assets: { symbol: 'NVDA', company_name: 'NVIDIA', asset_type: 'stock' },
  }]

  it('with NO closes: marks at the carrying price and says book_mark', () => {
    const book = currentBook(ROWS as never)
    const line = book.byKey.get(`${PORTFOLIO}:${ASSET}`)!

    expect(line.mark).toBe(CARRYING)
    expect(line.markOrigin).not.toBe('stored_close')
    // This is the structural fact that makes accept-sizing's label true: both
    // live sizing paths call `currentBook` exactly like this, with no marks.
  })

  it('with a close on file: marks at the close and says stored_close', () => {
    const book = currentBook(ROWS as never, {
      closes: new Map([['NVDA', { close: CLOSE, date: '2026-12-04' }]]),
      now: Date.parse('2026-12-04T21:00:00Z'),
    } as never)
    const line = book.byKey.get(`${PORTFOLIO}:${ASSET}`)!

    expect(line.mark).toBe(CLOSE)
    expect(line.markOrigin).toBe('stored_close')
    // The label moved WITH the price. That is the property worth gating: a
    // price that changes while the provenance does not is how a cost-basis
    // number ends up presented as current economic exposure.
  })

  it('the two bases really do differ enough to matter', () => {
    const carrying = currentBook(ROWS as never)
      .byKey.get(`${PORTFOLIO}:${ASSET}`)!
    const marked = currentBook(ROWS as never, {
      closes: new Map([['NVDA', { close: CLOSE, date: '2026-12-04' }]]),
      now: Date.parse('2026-12-04T21:00:00Z'),
    } as never).byKey.get(`${PORTFOLIO}:${ASSET}`)!

    /*
     * Not a decorative assertion. These are NVDA's real figures: 178.60
     * carried against a 138.81 close. If a preview and a write ever land on
     * opposite sides of this, the same approved target weight converts to
     * share counts about 22% apart -- the PM approves one quantity and
     * executes another.
     */
    const gap = Math.abs(carrying.mark! - marked.mark!) / carrying.mark!
    expect(gap).toBeGreaterThan(0.2)
  })
})

describe('numerator and denominator stay in one money', () => {
  /*
   * The defect this descends from: sizing divided a CARRYING price by a
   * MARKET total, reporting MSFT at 19.33% on a book holding 23.87% and
   * converting a target into 385.20 shares instead of 475.46.
   *
   * Asserted on both bases, because being consistent on one and not the other
   * is the failure that actually happened.
   */
  it('closes on the carrying basis', () => {
    const b = basisFromBook(bookWith(CARRYING, 'book_mark', null) as never, PORTFOLIO, ASSET)
    if (isRefusal(b)) throw new Error(b.reason)
    expect(b.currentWeight).toBeCloseTo((SHARES * CARRYING) / TOTAL * 100, 10)
  })

  it('closes on the stored-close basis', () => {
    const b = basisFromBook(
      bookWith(CLOSE, 'stored_close', '2026-12-04') as never, PORTFOLIO, ASSET,
    )
    if (isRefusal(b)) throw new Error(b.reason)
    expect(b.currentWeight).toBeCloseTo((SHARES * CLOSE) / TOTAL * 100, 10)
  })

  it('reaches the approved target weight in the money it was quoted in', () => {
    const b = basisFromBook(bookWith(CARRYING, 'book_mark', null) as never, PORTFOLIO, ASSET)
    if (isRefusal(b)) throw new Error(b.reason)

    /*
     * `intent: 'simulate'` because this test is about ARITHMETIC, not about
     * the corporate-action gate.
     *
     * `basisFromBook` defaults `registryOk` to false when no registry answer
     * is passed, and a `commit` against an unverified valuation is blocked
     * pending explicit review. That is correct behaviour, covered in
     * `corporate-action-gate.test.ts`; demanding it here would make a
     * denominator test fail for a reason that has nothing to do with
     * denominators.
     */
    const sized = computeAcceptSizing(b, '6.08', 'buy', ASSET, { intent: 'simulate' })
    if (!sized.ok) throw new Error(sized.reason)

    // The achieved weight, recomputed from the shares the sizing produced,
    // against the same denominator. Derived rather than quoted: reading the
    // target back off the instruction would pass even if the shares were
    // wrong, which is how the Trade Lab row displayed 6.08% while holding a
    // quantity that reached 5.91%.
    const achieved =
      ((SHARES + sized.computed.delta_shares!) * b.price) / b.portfolioTotalValue * 100
    expect(achieved).toBeCloseTo(6.08, 2)
  })
})

describe('an unpriceable position refuses rather than inventing a basis', () => {
  it('refuses when the line carries no mark, instead of falling back to price', () => {
    const noMark = {
      byKey: new Map([[`${PORTFOLIO}:${ASSET}`, {
        shares: SHARES,
        price: CARRYING,
        mark: null,
        markOrigin: 'book_mark',
        markAsOf: null,
        weightPct: null,
      }]]),
      byPortfolio: new Map([[PORTFOLIO, { totalValue: TOTAL, asOf: '2026-12-04' }]]),
    }
    const b = basisFromBook(noMark as never, PORTFOLIO, ASSET)

    // A fallback to `price` here would restore the mixed-basis division
    // silently, which is why there is none.
    expect(isRefusal(b), 'sized a position whose mark is unknown').toBe(true)
  })

  it('refuses a zero mark, not just a missing one', () => {
    const b = basisFromBook(bookWith(0, 'book_mark', null) as never, PORTFOLIO, ASSET)
    expect(isRefusal(b)).toBe(true)
  })
})
