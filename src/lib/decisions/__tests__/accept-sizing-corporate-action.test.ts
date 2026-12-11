/**
 * The corporate-action gate as the SIZING PATH applies it.
 *
 * ── What this file covers that `corporate-action-gate.test.ts` does not ───
 *
 * That suite tests the rule. This one tests the WIRING: that the sizing path
 * asks the gate at all, hands it the right sizing framework, and defaults to
 * the strict intent.
 *
 * A correct rule nothing calls is the exact failure this workstream exists
 * to fix. `fetchUnappliedEvents` had ZERO callers while ROKU sat mispriced
 * for 35 days behind a safeguard that was, in itself, working.
 *
 * So the assertions here are deliberately about plumbing:
 *
 *   - a bare percentage reaches the gate as `weight`, a share instruction as
 *     `shares`
 *   - the default intent is `commit`, so a caller that forgets gets the
 *     stricter answer rather than the permissive one
 *   - the verdict travels on the RESULT, including the success branch, so a
 *     surface can render the qualification without asking a second source
 *   - `basisFromBook` carries facts and does NOT decide, which is what keeps
 *     the rule in one place
 */
import { describe, it, expect } from 'vitest'

import {
  basisFromBook,
  computeAcceptSizing,
  isRefusal,
  type AcceptSizingBasis,
} from '../accept-sizing'

const ASSET = 'a-aapl'

/**
 * A clean, verified basis. Each test perturbs only the registry facts, so a
 * failure points at the gate rather than at the arithmetic.
 */
const CLEAN: AcceptSizingBasis = {
  currentShares: 100,
  currentWeight: 20,
  price: 200,
  portfolioTotalValue: 100000,
  asOf: '2026-12-04',
  isNewPosition: false,
  priceBasis: 'book_mark',
  priceAsOf: null,
  registryOk: true,
  affectedSymbols: [],
}

const basis = (over: Partial<AcceptSizingBasis> = {}): AcceptSizingBasis => ({ ...CLEAN, ...over })

describe('the sizing path asks the gate at all', () => {
  it('refuses a weight commit when the traded security is affected', () => {
    const out = computeAcceptSizing(
      basis({ affectedSymbols: ['AAPL'] }), '25', 'buy', ASSET, { symbol: 'AAPL' },
    )
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.reason).toMatch(/^AAPL has a verified corporate action/)
  })

  it('carries the gate verdict on the refusal, so a surface can tell why', () => {
    const out = computeAcceptSizing(
      basis({ affectedSymbols: ['AAPL'] }), '25', 'buy', ASSET, { symbol: 'AAPL' },
    )
    if (out.ok) throw new Error('expected a refusal')
    expect(out.gate?.allow).toBe(false)
    expect(out.gate?.affected).toEqual(['AAPL'])
  })

  it('carries the gate verdict on SUCCESS too', () => {
    /*
     * Allowed is not the same as nothing to say. A share-count commit
     * against a book with an affected holding proceeds, and the weights
     * shown beside it are provisional.
     */
    // `#150` is this product's share syntax: a target share count. Not
     // "1000 sh", which the parser rejects.
    const out = computeAcceptSizing(
      basis({ affectedSymbols: ['ROKU'] }), '#150', 'buy', ASSET, { symbol: 'AAPL' },
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.gate.qualification).toMatch(
      /portfolio weights and totals shown beside it are provisional/,
    )
  })

  it('says nothing when the book is clean and verified', () => {
    const out = computeAcceptSizing(basis(), '25', 'buy', ASSET, { symbol: 'AAPL' })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.gate.qualification).toBeNull()
  })
})

describe('the sizing framework reaches the gate correctly', () => {
  const affected = { affectedSymbols: ['ROKU'] }

  it('treats a bare percentage as weight-based, so a commit is blocked', () => {
    const out = computeAcceptSizing(basis(affected), '25', 'buy', ASSET, { symbol: 'AAPL' })
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.reason).toMatch(/denominator known to be wrong/)
  })

  it('treats a share instruction as share-based, so a commit proceeds', () => {
    const out = computeAcceptSizing(basis(affected), '#150', 'buy', ASSET, { symbol: 'AAPL' })
    expect(out.ok).toBe(true)
  })

  it('treats a share DELTA the same way', () => {
    const out = computeAcceptSizing(basis(affected), '#+50', 'buy', ASSET, { symbol: 'AAPL' })
    expect(out.ok).toBe(true)
  })

  it('allows a weight-based SIMULATION off the same numbers', () => {
    const out = computeAcceptSizing(
      basis(affected), '25', 'buy', ASSET, { symbol: 'AAPL', intent: 'simulate' },
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.gate.qualification).toMatch(/This simulation is provisional/)
    // The number is still produced. Withholding it would hide a figure that
    // is correct for the weight requested.
    expect(out.computed.delta_shares).not.toBeNull()
  })
})

describe('the default intent is the strict one', () => {
  it('blocks a weight commit with no intent passed', () => {
    /*
     * A caller that forgets must get the SAFER answer. Defaulting to
     * `simulate` would mean every call site not yet converted silently
     * commits against an unverified book.
     */
    const out = computeAcceptSizing(basis({ affectedSymbols: ['ROKU'] }), '25', 'buy', ASSET)
    expect(out.ok).toBe(false)
  })

  it('blocks a commit when the registry did not answer', () => {
    const out = computeAcceptSizing(basis({ registryOk: false }), '25', 'buy', ASSET)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.gate?.requiresReview).toBe(true)
  })

  it('allows that commit once explicitly reviewed', () => {
    const out = computeAcceptSizing(
      basis({ registryOk: false }), '25', 'buy', ASSET,
      { acknowledgedUnverified: true },
    )
    expect(out.ok).toBe(true)
  })

  it('allows exploration while the registry is down', () => {
    const out = computeAcceptSizing(
      basis({ registryOk: false }), '25', 'buy', ASSET, { intent: 'simulate' },
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.gate.qualification).toMatch(/Nothing is confirmed either/)
  })
})

describe('basisFromBook carries the registry facts without deciding', () => {
  const book = () => ({
    byKey: new Map([[`p1:${ASSET}`, {
      shares: 100, price: 200, mark: 200, markOrigin: 'stored_close',
      markAsOf: '2026-12-04', weightPct: 20,
    }]]),
    byPortfolio: new Map([['p1', { totalValue: 100000, asOf: '2026-12-04' }]]),
  })

  it('defaults registryOk to FALSE when the caller passed no answer', () => {
    /*
     * The fail-safe direction. A default of true would have an absent answer
     * report a verified book, which is the original defect in one line.
     */
    const b = basisFromBook(book() as never, 'p1', ASSET)
    if (isRefusal(b)) throw new Error(b.reason)
    expect(b.registryOk).toBe(false)
  })

  it('does NOT refuse on its own, even for an affected traded security', () => {
    /*
     * The decision needs the parsed sizing framework, which this function
     * does not have. It used to refuse here, which meant the rule existed in
     * two places and could drift apart. Pinned so a later change does not
     * quietly reintroduce the second copy.
     */
    const b = basisFromBook(book() as never, 'p1', ASSET, {
      ok: true, affectedSymbols: new Set(['AAPL']),
    })
    expect(isRefusal(b)).toBe(false)
    if (isRefusal(b)) return
    expect(b.affectedSymbols).toEqual(['AAPL'])
  })

  it('passes those facts through to a refusal at sizing time', () => {
    const b = basisFromBook(book() as never, 'p1', ASSET, {
      ok: true, affectedSymbols: new Set(['AAPL']),
    })
    if (isRefusal(b)) throw new Error(b.reason)
    const out = computeAcceptSizing(b, '25', 'buy', ASSET, { symbol: 'AAPL' })
    expect(out.ok).toBe(false)
  })

  it('sorts the symbols it carries, so the order is not query-dependent', () => {
    const b = basisFromBook(book() as never, 'p1', ASSET, {
      ok: true, affectedSymbols: new Set(['ROKU', 'ABC']),
    })
    if (isRefusal(b)) throw new Error(b.reason)
    expect(b.affectedSymbols).toEqual(['ABC', 'ROKU'])
  })
})
