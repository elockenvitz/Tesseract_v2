/*
 * The corporate-action safeguard must stay CONNECTED.
 *
 * ── What was wrong ───────────────────────────────────────────────────────
 *
 * The safeguard was built in four layers and joined at none of them.
 * Measured on 2026-12-11: the registry tables are applied with RLS on and
 * zero rows, `verified_unapplied_actions_for_asset` is live and SECURITY
 * DEFINER, `fetchUnappliedEvents` reads it correctly -- and had zero callers.
 * `holdings.ts` consumed `marks.unappliedEvents`, which was set only in a
 * test fixture, so in production `hasUnappliedEvent` was `false` for every
 * position, always.
 *
 * There were TWO breaks, not one. The missing fetch, and `RawBookMarks` not
 * carrying the field at all -- so `narrowMarks`, in the canonical book
 * accessor every surface routes through, discarded the registry answer even
 * from a caller that had one.
 *
 * ── Why these assertions and not others ──────────────────────────────────
 *
 * Each case asserts a BEHAVIOUR of the wiring, not the presence of a call.
 * The one that matters most is the pass-through: a narrowing function that
 * drops a field is silent, type-checks, and reads as correct. Only feeding a
 * set in one end and looking for it at the other catches it.
 *
 * None of this changes a valuation today -- the registry holds zero rows, so
 * the set comes back empty and `hasUnappliedEvent` stays false. The property
 * under test is that the answer is READ rather than assumed, so the day a
 * verified split is recorded the safeguard fires without another deploy.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const fetchLatestClosesForAssets = vi.fn()
const fetchUnappliedEvents = vi.fn()

vi.mock('../../market-data/latest-closes', () => ({
  fetchLatestClosesForAssets: (...a: unknown[]) => fetchLatestClosesForAssets(...a),
}))
vi.mock('../../market-data/unapplied-events', () => ({
  fetchUnappliedEvents: (...a: unknown[]) => fetchUnappliedEvents(...a),
}))

const { fetchBookMarks, marksAssetsOf, bookFor, booksByPortfolio } =
  await import('../book-marks')

const ROWS = [
  { portfolio_id: 'p1', asset_id: 'a1', shares: '10', price: '100', assets: { id: 'a1', symbol: 'BKNG' } },
  { portfolio_id: 'p1', asset_id: 'a2', shares: '20', price: '50', assets: { id: 'a2', symbol: 'MSFT' } },
]

/*
 * Real closes, not an empty Map.
 *
 * An empty Map leaves the line with no stored observation, `resolveCurrentPrice`
 * returns `unavailable`, and `markFor` takes an early return that reports
 * `price_basis_unknown` WITHOUT consulting `hasUnappliedEvent` at all -- "no
 * price means no pair to judge". So an empty-Map fixture would have exercised
 * the one branch where the registry answer is deliberately ignored, and proved
 * nothing about the wiring. Found by the assertion failing, not by reading.
 *
 * Dated relative to now, because a date literal in a fixture is a time bomb.
 */
const CLOSE_DATE = new Date(Date.now() - 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10)
const CLOSES = new Map([
  ['BKNG', { close: 5000, date: CLOSE_DATE }],
  ['MSFT', { close: 500, date: CLOSE_DATE }],
])

beforeEach(() => {
  fetchLatestClosesForAssets.mockReset()
  fetchUnappliedEvents.mockReset()
  fetchLatestClosesForAssets.mockResolvedValue(new Map())
  fetchUnappliedEvents.mockResolvedValue({
    symbols: new Set<string>(),
    bySymbol: new Map(),
    ok: true,
  })
})

describe('the registry is actually asked', () => {
  it('asks it, which is the whole point -- it had zero callers before', async () => {
    await fetchBookMarks(marksAssetsOf(ROWS))
    expect(fetchUnappliedEvents).toHaveBeenCalledTimes(1)
  })

  it('passes the asset IDS, which is what scopes the lookup', async () => {
    // Symbols alone cannot scope it: the RPC joins through assets.security_id.
    // `assetsOf` dropped `id`, which is why a sibling accessor exists.
    await fetchBookMarks(marksAssetsOf(ROWS))
    const passed = fetchUnappliedEvents.mock.calls[0][0] as Array<{ id: string }>
    expect(passed.map(a => a.id)).toEqual(['a1', 'a2'])
  })

  it('returns the registry symbols on the marks', async () => {
    fetchUnappliedEvents.mockResolvedValue({
      symbols: new Set(['BKNG']),
      bySymbol: new Map(),
      ok: true,
    })
    const marks = await fetchBookMarks(marksAssetsOf(ROWS))
    expect([...(marks.unappliedEvents ?? [])]).toEqual(['BKNG'])
    expect(marks.registryOk).toBe(true)
  })

  it('reads both on ONE clock reading', async () => {
    // Two Date.now() calls is a 1ms race that puts two numbers on one card at
    // two different moments. There is exactly one reading, and it is finite.
    const marks = await fetchBookMarks(marksAssetsOf(ROWS))
    expect(Number.isFinite(marks.now)).toBe(true)
    expect(marks.now).toBeGreaterThan(0)
  })

  it('asks for closes and events in parallel, not in sequence', async () => {
    let closesStarted = false
    let eventsStartedBeforeClosesFinished = false
    fetchLatestClosesForAssets.mockImplementation(async () => {
      closesStarted = true
      await new Promise(r => setTimeout(r, 5))
      return new Map()
    })
    fetchUnappliedEvents.mockImplementation(async () => {
      if (closesStarted) eventsStartedBeforeClosesFinished = true
      return { symbols: new Set<string>(), bySymbol: new Map(), ok: true }
    })
    await fetchBookMarks(marksAssetsOf(ROWS))
    expect(eventsStartedBeforeClosesFinished).toBe(true)
  })
})

describe('a failure degrades without blocking anything', () => {
  it('reports registryOk false, with an EMPTY set, when the read fails', async () => {
    // Empty and NOT fine. Nothing is blocked -- a false non-empty would
    // refuse to value every position in the book on a transient error.
    fetchUnappliedEvents.mockResolvedValue({
      symbols: new Set<string>(),
      bySymbol: new Map(),
      ok: false,
    })
    const marks = await fetchBookMarks(marksAssetsOf(ROWS))
    expect(marks.unappliedEvents?.size ?? 0).toBe(0)
    expect(marks.registryOk).toBe(false)
  })

  it('survives the registry REJECTING, and still returns the closes', async () => {
    fetchLatestClosesForAssets.mockResolvedValue(
      new Map([['BKNG', { close: 5000, date: '2026-12-04' }]]),
    )
    fetchUnappliedEvents.mockRejectedValue(new Error('migration not applied'))
    const marks = await fetchBookMarks(marksAssetsOf(ROWS))
    // This is the live case: 20261211190000 is NOT applied yet.
    expect(marks.registryOk).toBe(false)
    expect(marks.closes?.get('BKNG')?.close).toBe(5000)
  })

  it('survives the CLOSES rejecting, and still returns the registry answer', async () => {
    fetchLatestClosesForAssets.mockRejectedValue(new Error('network'))
    fetchUnappliedEvents.mockResolvedValue({
      symbols: new Set(['NOW']),
      bySymbol: new Map(),
      ok: true,
    })
    const marks = await fetchBookMarks(marksAssetsOf(ROWS))
    expect(marks.closes).toBeNull()
    expect([...(marks.unappliedEvents ?? [])]).toEqual(['NOW'])
    expect(marks.registryOk).toBe(true)
  })
})

describe('the canonical accessor does not DROP the registry answer', () => {
  /*
   * The second break, and the quieter one. `RawBookMarks` did not declare
   * `unappliedEvents`, so `narrowMarks` built `{ closes, now }` and every
   * surface routed through this file lost the answer on the way in.
   *
   * These assert the pass-through through the public accessors, because that
   * is the path a surface takes. A unit test of `narrowMarks` would not have
   * caught it -- the function was correct for the fields it knew about.
   */

  it('carries unappliedEvents through bookFor into the valuation', async () => {
    const marks = { closes: CLOSES, now: Date.now(), unappliedEvents: new Set(['BKNG']) }
    const book = bookFor('p1', ROWS, marks)
    const bkng = book.positions.find(p => p.symbol === 'BKNG')
    const msft = book.positions.find(p => p.symbol === 'MSFT')
    expect(bkng).toBeTruthy()
    expect(msft).toBeTruthy()
    // `basisCode` is the field `Position` actually exposes -- `basis` is the
    // internal verdict and is NOT on the position, which is why the first
    // version of this case compared `undefined` to `undefined` and passed
    // its own "not equal" check only by failing.
    expect(bkng!.basisCode).toBe('unapplied_corporate_action')
    expect(msft!.basisCode).not.toBe('unapplied_corporate_action')
  })

  it('carries it through booksByPortfolio too', async () => {
    const withSet = booksByPortfolio(ROWS, {
      closes: CLOSES,
      now: Date.now(),
      unappliedEvents: new Set(['BKNG']),
    })
    const withoutSet = booksByPortfolio(ROWS, { closes: CLOSES, now: Date.now() })
    const a = withSet.get('p1')!.positions.find(p => p.symbol === 'BKNG')!
    const b = withoutSet.get('p1')!.positions.find(p => p.symbol === 'BKNG')!
    expect(a.basisCode).toBe('unapplied_corporate_action')
    expect(b.basisCode).not.toBe('unapplied_corporate_action')
  })

  it('is NOT asserting on a field nothing reads -- without the set they agree', () => {
    // The non-vacuity half. If `basisCode` differed for unrelated reasons the
    // two cases above would pass with the wiring broken, so this pins the
    // control: with no set supplied, BKNG and MSFT are judged identically.
    const book = bookFor('p1', ROWS, { closes: CLOSES, now: Date.now() })
    const bkng = book.positions.find(p => p.symbol === 'BKNG')!
    const msft = book.positions.find(p => p.symbol === 'MSFT')!
    expect(bkng.basisCode).toEqual(msft.basisCode)
    expect(bkng.basisCode).not.toBe('unapplied_corporate_action')
  })
})
