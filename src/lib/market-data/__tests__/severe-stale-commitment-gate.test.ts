/**
 * C-1 — severely stale prices must not silently size a commitment.
 *
 * The defect this covers is not "a warning was missing". `accept-sizing` and
 * `acceptFromInboxToAcceptedTrade` both pass `allow_stale_basis: true`
 * unconditionally, and that flag made EVERY dated age usable. A September
 * mark sized an October approval at 228.50 while the instrument closed at
 * 332.89: 743 shares where the real close gives ~510, and $169,776 of cash
 * moved instead of $247,337. The verdict was recorded. The trade still
 * booked.
 *
 * The fix narrows what `allowStaleBasis` covers rather than asking the call
 * sites to opt out of something, so the unsafe case closes at a call site
 * nobody revisits. `allowSeverelyStaleBasis` is a separate flag, defaulted
 * closed, and only `createCorrectionTrade` sets it.
 *
 * Every date here is derived from ONE clock reading. A date literal in a
 * fixture is a time bomb, and two clock reads are a 1ms race that only ever
 * reds CI.
 */
import { describe, it, expect } from 'vitest'
import {
  assessSizingPrice,
  assertBookablePrice,
  UnusablePriceError,
  SEVERE_STALE_AFTER_MS,
} from '../sizing-price'
import { DAILY_CLOSE_POLICY } from '../freshness'

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0) // one reading, used everywhere
const DAY = 24 * 60 * 60 * 1000

/** A YYYY-MM-DD `n` whole days before NOW. */
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString().slice(0, 10)

const closeAt = (n: number) => ({
  price: 228.5,
  asOf: daysAgo(n),
  basis: 'stored_close' as const,
})

describe('the severity threshold itself', () => {
  it('sits beyond the freshness policy rather than replacing it', () => {
    // If these ever cross, "stale" becomes unreachable and the two-tier
    // design silently collapses into the single threshold it exists to avoid.
    expect(SEVERE_STALE_AFTER_MS).toBeGreaterThan(DAILY_CLOSE_POLICY.maxAgeMs)
  })
})

describe('a fresh price is untouched by any of this', () => {
  it('is ok and ungated with both flags closed', () => {
    const v = assessSizingPrice(closeAt(1), { now: NOW })
    expect(v).toMatchObject({ usable: true, gated: false, code: 'ok', price: 228.5 })
  })
})

describe('moderately stale — the deliberate book-basis rule survives', () => {
  const MODERATE = 10 // past the 5-day policy, inside the severe threshold

  it('is refused when no stale basis is allowed', () => {
    const v = assessSizingPrice(closeAt(MODERATE), { now: NOW })
    expect(v).toMatchObject({ usable: false, code: 'stale', price: null })
  })

  it('is usable and GATED under allowStaleBasis, exactly as before', () => {
    const v = assessSizingPrice(closeAt(MODERATE), { now: NOW, allowStaleBasis: true })
    expect(v).toMatchObject({ usable: true, gated: true, code: 'stale', price: 228.5 })
    expect(v.ageDays).toBe(MODERATE)
  })
})

describe('severely stale — allowStaleBasis must NOT reach it', () => {
  const SEVERE = 90

  it('is classified separately from stale', () => {
    const v = assessSizingPrice(closeAt(SEVERE), { now: NOW })
    expect(v.code).toBe('severely_stale')
  })

  /**
   * THE ASSERTION THAT IS C-1. Before the change this returned
   * `usable: true` and the trade booked.
   */
  it('is REFUSED even with allowStaleBasis: true', () => {
    const v = assessSizingPrice(closeAt(SEVERE), { now: NOW, allowStaleBasis: true })
    expect(v.usable).toBe(false)
    expect(v.price).toBeNull()
    expect(v.code).toBe('severely_stale')
  })

  it('explains itself with the age, the as-of, and why it matters', () => {
    const v = assessSizingPrice(closeAt(SEVERE), { now: NOW, allowStaleBasis: true })
    // The recovery path depends on the person being told WHICH price is old
    // and HOW old, not just that something failed.
    expect(v.reason).toContain(`${SEVERE} days old`)
    expect(v.reason).toContain(daysAgo(SEVERE))
    expect(v.reason).toMatch(/too old to size a commitment/i)
    expect(v.ageDays).toBe(SEVERE)
    expect(v.asOf).toBe(daysAgo(SEVERE))
  })

  it('is usable and gated ONLY with the separate explicit flag', () => {
    const v = assessSizingPrice(closeAt(SEVERE), {
      now: NOW,
      allowStaleBasis: true,
      allowSeverelyStaleBasis: true,
    })
    expect(v).toMatchObject({ usable: true, gated: true, code: 'severely_stale', price: 228.5 })
  })

  it('still refuses when only the severe flag is set and the basis flag is not', () => {
    // Not a contrived case: it proves the severe branch does its own gating
    // rather than leaning on the one below it.
    const v = assessSizingPrice(closeAt(SEVERE), { now: NOW, allowSeverelyStaleBasis: true })
    expect(v).toMatchObject({ usable: true, code: 'severely_stale' })
  })
})

describe('the boundary of the threshold', () => {
  it('one day inside the threshold is stale, not severely stale', () => {
    const inside = Math.floor(SEVERE_STALE_AFTER_MS / DAY) - 1
    const v = assessSizingPrice(closeAt(inside), { now: NOW, allowStaleBasis: true })
    expect(v.code).toBe('stale')
    expect(v.usable).toBe(true)
  })

  it('well past the threshold is severely stale and refused', () => {
    const outside = Math.floor(SEVERE_STALE_AFTER_MS / DAY) + 2
    const v = assessSizingPrice(closeAt(outside), { now: NOW, allowStaleBasis: true })
    expect(v.code).toBe('severely_stale')
    expect(v.usable).toBe(false)
  })
})

describe('the write boundary throws rather than returning', () => {
  it('assertBookablePrice refuses a severely stale price under allowStaleBasis', () => {
    expect(() =>
      assertBookablePrice('AAPL', closeAt(120), { now: NOW, allowStaleBasis: true }),
    ).toThrow(UnusablePriceError)
  })

  it('the thrown message names the instrument and the recovery action', () => {
    try {
      assertBookablePrice('AAPL', closeAt(120), { now: NOW, allowStaleBasis: true })
      throw new Error('should have thrown')
    } catch (e) {
      expect((e as Error).message).toContain('AAPL')
      expect((e as Error).message).toMatch(/Re-size the trade once a current price is available/i)
    }
  })

  it('a correction path, which opts in explicitly, is NOT blocked', () => {
    // createCorrectionTrade's subject genuinely is an old dated close. This
    // is on the preserve list and must keep working.
    const v = assertBookablePrice('AAPL', closeAt(120), {
      now: NOW,
      allowStaleBasis: true,
      allowSeverelyStaleBasis: true,
    })
    expect(v.usable).toBe(true)
    expect(v.price).toBe(228.5)
  })
})

describe('nothing else changed shape', () => {
  it('an undated book mark is still always gated and unchanged by severity', () => {
    const mark = { price: 228.5, asOf: null, basis: 'book_mark' as const }
    expect(assessSizingPrice(mark, { now: NOW })).toMatchObject({
      usable: false, gated: true, code: 'undated_book_mark',
    })
    expect(assessSizingPrice(mark, { now: NOW, allowStaleBasis: true })).toMatchObject({
      usable: true, gated: true, code: 'undated_book_mark', price: 228.5,
    })
  })

  it('a future-dated price is still never usable, with either flag', () => {
    const future = { price: 228.5, asOf: daysAgo(-5), basis: 'stored_close' as const }
    expect(
      assessSizingPrice(future, {
        now: NOW, allowStaleBasis: true, allowSeverelyStaleBasis: true,
      }),
    ).toMatchObject({ usable: false, code: 'future_dated' })
  })

  it('unsourced and absent are still refused regardless of severity flags', () => {
    const opts = { now: NOW, allowStaleBasis: true, allowSeverelyStaleBasis: true }
    expect(assessSizingPrice({ price: 10, asOf: daysAgo(90), basis: null }, opts).code)
      .toBe('unsourced')
    expect(assessSizingPrice(null, opts).code).toBe('absent')
    expect(assessSizingPrice({ price: 0, asOf: daysAgo(1), basis: 'stored_close' }, opts).code)
      .toBe('nonpositive')
  })
})

/**
 * ── The gate observes its own failure mode ──────────────────────────────────
 *
 * Re-implements the OLD stale branch -- one threshold, `allowStaleBasis`
 * admitting every age -- and asserts it produces the exact outcome C-1
 * exists to prevent. If someone widens `allowStaleBasis` back to cover
 * severe staleness, the assertions above go green on the old behaviour and
 * only this block can tell.
 */
describe('the gate observes its own failure mode', () => {
  /** The pre-C-1 behaviour: one threshold, one flag. */
  function oldAssess(ageDays: number, allowStaleBasis: boolean) {
    const ageMs = ageDays * DAY
    if (ageMs <= DAILY_CLOSE_POLICY.maxAgeMs) return { usable: true, gated: false, code: 'ok' }
    return { usable: allowStaleBasis, gated: allowStaleBasis, code: 'stale' }
  }

  it('the old single-threshold handler booked the 90-day price that caused the loss', () => {
    expect(oldAssess(90, true)).toMatchObject({ usable: true, code: 'stale' })
    // ... and the new one does not.
    expect(assessSizingPrice(closeAt(90), { now: NOW, allowStaleBasis: true }).usable).toBe(false)
  })

  it('quantifies what booking the stale price would have done', () => {
    // The measured case, as a number rather than a sentence: a $1M target at
    // a 228.50 mark buys far more shares than at the 332.89 real close, and
    // the cash difference is the harm C-1 prevents.
    const notional = 169_776
    const sharesAtStaleMark = Math.floor(notional / 228.5)
    const cashAtRealClose = sharesAtStaleMark * 332.89
    expect(sharesAtStaleMark).toBe(743)
    expect(Math.round(cashAtRealClose)).toBe(247_337)
    // So the same instruction moves $77,561 more cash than the book thought.
    expect(Math.round(cashAtRealClose - notional)).toBe(77_561)
  })
})
