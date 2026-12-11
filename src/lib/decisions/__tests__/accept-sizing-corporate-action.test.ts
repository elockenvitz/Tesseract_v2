/**
 * Sizing a trade against a book that carries an unapplied corporate action.
 *
 * ── The two outcomes, and why they are different ─────────────────────────
 *
 * This is a commitment boundary: approving writes a share count, a notional
 * and an assumed execution price, and `createAcceptedTrade` is the only
 * insert that does it. So the question "can this be sized" has to be
 * answered before the number is shown, not after it is acted on.
 *
 * There are two distinct problems and they deserve two distinct answers:
 *
 *   the sized asset is affected   REFUSE. `target = current + delta` needs a
 *                                 trustworthy `current`. A share count a
 *                                 verified event has not been applied to is
 *                                 wrong by exactly the event ratio, so a
 *                                 delta computed off it is a confidently
 *                                 wrong order.
 *
 *   another holding is affected   WARN, and still show the number. This
 *                                 asset's own shares and price are sound, so
 *                                 the delta is right for the weight asked
 *                                 for. What is wrong is the DENOMINATOR the
 *                                 weight is a share of.
 *
 * Collapsing those two into one answer loses real information either way:
 * refusing both withholds a correct figure, and warning on both lets a
 * provably wrong order through with a sentence attached.
 *
 * ── Why these tests are on `basisFromBook` ───────────────────────────────
 *
 * It is the PREVIEW path, and the preview is where a divergence would
 * actually hurt: the PM would see a confident share count and only meet the
 * refusal on clicking. The server path applies the identical rule from the
 * identical registry answer.
 */
import { describe, it, expect } from 'vitest'

import { basisFromBook, computeAcceptSizing, isRefusal } from '../accept-sizing'

const PORTFOLIO = 'p1'
const ASSET = 'a-aapl'

/**
 * A two-name book. AAPL is the asset being sized; the second name exists so
 * "another holding is affected" is expressible at all.
 */
function book() {
  return {
    byKey: new Map([
      [`${PORTFOLIO}:${ASSET}`, {
        shares: 100,
        price: 200,
        mark: 200,
        markOrigin: 'stored_close',
        markAsOf: '2026-12-04',
        weightPct: 20,
      }],
      [`${PORTFOLIO}:a-roku`, {
        shares: 500,
        price: 68.5,
        mark: 68.5,
        markOrigin: 'book_mark',
        markAsOf: null,
        weightPct: 80,
      }],
    ]),
    byPortfolio: new Map([[PORTFOLIO, { totalValue: 100000, asOf: '2026-12-04' }]]),
  }
}

const sized = (registry?: { affectedSymbols: ReadonlySet<string>; symbol: string | null }) =>
  basisFromBook(book() as never, PORTFOLIO, ASSET, registry)

describe('the asset being sized is affected', () => {
  const r = () => sized({ affectedSymbols: new Set(['AAPL']), symbol: 'AAPL' })

  it('refuses rather than returning a share count', () => {
    const basis = r()
    expect(isRefusal(basis)).toBe(true)
  })

  it('says what is wrong and what to do about it', () => {
    const basis = r()
    if (!isRefusal(basis)) throw new Error('expected a refusal')
    expect(basis.reason).toMatch(/^AAPL has a verified corporate action/)
    expect(basis.reason).toMatch(/wrong by the event ratio/)
    expect(basis.reason).toMatch(/cannot be converted into a share delta/)
  })

  it('does not leak a number through the sizing computation', () => {
    /*
     * The refusal has to happen BEFORE `computeAcceptSizing`, not alongside
     * it. A refusal the caller can ignore is how a wrong order reaches a
     * commit path that only checks `ok` on the last step.
     */
    const basis = r()
    if (!isRefusal(basis)) throw new Error('expected a refusal')
    expect(basis).not.toHaveProperty('currentShares')
    expect(basis).not.toHaveProperty('portfolioTotalValue')
  })
})

describe('another holding in the book is affected', () => {
  const r = () => sized({ affectedSymbols: new Set(['ROKU']), symbol: 'AAPL' })

  it('does NOT refuse: the delta is still right for the weight requested', () => {
    expect(isRefusal(r())).toBe(false)
  })

  it('still computes a share count, so a correct figure is not withheld', () => {
    const basis = r()
    if (isRefusal(basis)) throw new Error('did not expect a refusal')
    const out = computeAcceptSizing(basis, '25', 'buy', ASSET)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.computed.delta_shares).not.toBeNull()
  })

  it('warns, naming the other holding and the reason', () => {
    const basis = r()
    if (isRefusal(basis)) throw new Error('did not expect a refusal')
    expect(basis.registryWarning).toMatch(/^ROKU has a verified corporate action/)
    expect(basis.registryWarning).toMatch(/this book total is wrong/)
    expect(basis.registryWarning).toMatch(/does not add up/)
  })

  it('says the delta shown IS correct, so the warning is not read as "ignore this"', () => {
    const basis = r()
    if (isRefusal(basis)) throw new Error('did not expect a refusal')
    expect(basis.registryWarning).toMatch(/share delta shown is correct for the weight requested/)
  })

  it('pluralises for several affected holdings and sorts them', () => {
    const basis = basisFromBook(
      book() as never,
      PORTFOLIO,
      ASSET,
      { affectedSymbols: new Set(['ROKU', 'ABC']), symbol: 'AAPL' },
    )
    if (isRefusal(basis)) throw new Error('did not expect a refusal')
    expect(basis.registryWarning).toMatch(/^ABC, ROKU have a verified corporate action/)
  })

  it('excludes the sized symbol from the "others" list', () => {
    const basis = basisFromBook(
      book() as never,
      PORTFOLIO,
      ASSET,
      // AAPL is in the set AND is the sized symbol, so the earlier refusal
      // fires. This pins that the refusal takes precedence over the warning.
      { affectedSymbols: new Set(['AAPL', 'ROKU']), symbol: 'AAPL' },
    )
    expect(isRefusal(basis)).toBe(true)
  })
})

describe('a registry that did not answer changes nothing here', () => {
  it('produces no refusal and no warning when the set is empty', () => {
    const basis = sized({ affectedSymbols: new Set<string>(), symbol: 'AAPL' })
    expect(isRefusal(basis)).toBe(false)
    if (isRefusal(basis)) return
    expect(basis.registryWarning).toBeNull()
  })

  it('produces no refusal and no warning when no registry is passed at all', () => {
    /*
     * Deliberate: an unreachable registry is reported at the PORTFOLIO
     * level. Warning here too would put a sentence on every approval until
     * the batched RPC is deployed, which is how a warning becomes wallpaper
     * and stops being read. It is NOT a claim the book is clean.
     */
    const basis = sized()
    expect(isRefusal(basis)).toBe(false)
    if (isRefusal(basis)) return
    expect(basis.registryWarning).toBeNull()
  })

  it('still sizes normally with no registry answer', () => {
    const basis = sized()
    if (isRefusal(basis)) throw new Error('did not expect a refusal')
    const out = computeAcceptSizing(basis, '25', 'buy', ASSET)
    expect(out.ok).toBe(true)
  })
})

describe('the symbol the registry is matched on', () => {
  it('does not refuse when the affected symbol is a DIFFERENT name', () => {
    const basis = sized({ affectedSymbols: new Set(['MSFT']), symbol: 'AAPL' })
    expect(isRefusal(basis)).toBe(false)
  })

  it('cannot refuse when the sized asset has no symbol to match', () => {
    /*
     * Asserting the real limitation rather than pretending it is covered:
     * the registry answers by symbol, so an asset with no symbol cannot be
     * matched and is sized without a registry opinion. It is reported here
     * so the gap is visible rather than discovered later.
     */
    const basis = sized({ affectedSymbols: new Set(['AAPL']), symbol: null })
    expect(isRefusal(basis)).toBe(false)
  })
})
