/**
 * Which price a decision is measured against today.
 *
 * `assets.current_price` carries no date and is written by whatever last
 * touched the asset row. Measuring against it reported Bogey Cap's MSFT trade
 * -- executed at 501.11 against a 497.12 close -- as -23.1%, because the
 * comparison price was a month old. The cached close is dated, canonical, and
 * what every other surface already measures against.
 *
 * ── A3 changed one assertion in this file, deliberately ──────────────────
 *
 * "falls back to the asset price when nothing is cached, undated and flagged"
 * asserted that a price with NO DATE was returned with `stale: true`. That
 * test passed for the whole life of the defect it was written to close. It
 * encoded a compromise -- return the bad number, flag it -- and a flag is
 * only as good as the caller that reads it. The number is the easiest field
 * to read off the object; `stale` is the easiest to ignore.
 *
 * `currentPriceFor` now asks the pricing authority for the `valuation`
 * purpose, whose policy sets `allowUndated: false`. So that candidate is
 * refused and the function returns null, which the one caller already treats
 * as "no entry in the price map" and renders as unavailable. The assertion
 * below is its exact inverse, and the reasoning is in the module header.
 *
 * This is not a weakened test. It is a stronger claim: the undated column
 * cannot reach an outcome calculation at all, rather than reaching it wearing
 * a label.
 */
import { describe, it, expect } from 'vitest'
import { currentPriceFor, resolveCurrentPriceFor } from '../current-price'
import { DAILY_CLOSE_POLICY } from '../../market-data/freshness'
import { SEVERE_STALE_AFTER_MS } from '../../pricing/purpose'

const DAY = 86_400_000
// One clock reading for the whole file: two `Date.now()` calls a millisecond
// apart have reddened CI here before.
const NOW = Date.now()
const at = (days: number) => new Date(NOW - days * DAY).toISOString().slice(0, 10)

describe('choosing the current price', () => {
  it('prefers a newer cached close over a stale asset price', () => {
    // The live shape: MSFT's close is today, `assets.current_price` a month old.
    const picked = currentPriceFor({ close: 497.12, date: at(0) }, 385.2, NOW)!
    expect(picked).toMatchObject({ price: 497.12, asOf: at(0), stale: false })
  })

  it('carries the close’s own date, so the surface can say how current it is', () => {
    expect(currentPriceFor({ close: '250.5', date: at(1) }, null, NOW)!.asOf).toBe(at(1))
  })

  it('flags a close older than the daily-close policy rather than hiding it', () => {
    const days = DAILY_CLOSE_POLICY.maxAgeMs / DAY + 3
    const picked = currentPriceFor({ close: 100, date: at(days) }, null, NOW)!
    // Still used -- it is dated, and a reader can see the age -- but not
    // presented as current.
    expect(picked).toMatchObject({ price: 100, stale: true })
    expect(picked.asOf).toBe(at(days))
  })

  it('refuses the undated asset column instead of returning it flagged', () => {
    // The inverted assertion. 385.20 is the exact value that produced the
    // -23.1% on a trade executed at 501.11.
    expect(currentPriceFor(null, 385.2, NOW)).toBeNull()
  })

  it('returns nothing when no trustworthy price exists, so nothing is fabricated', () => {
    expect(currentPriceFor(null, null, NOW)).toBeNull()
    expect(currentPriceFor(null, 0, NOW)).toBeNull()
    expect(currentPriceFor({ close: null, date: at(0) }, null, NOW)).toBeNull()
    expect(currentPriceFor({ close: -4, date: at(0) }, undefined, NOW)).toBeNull()
  })

  it('rejects a non-positive close even though it is dated', () => {
    // This used to be provable through the asset-price argument. It no longer
    // is -- that candidate is refused for being undated, which would mask a
    // regression in value validation -- so it is asserted on the close, the
    // one candidate a valuation can actually reach.
    expect(currentPriceFor({ close: 0, date: at(0) }, null, NOW)).toBeNull()
    expect(currentPriceFor({ close: '-12.5', date: at(0) }, null, NOW)).toBeNull()
    expect(currentPriceFor({ close: 'not a number', date: at(0) }, null, NOW)).toBeNull()
  })
})

describe('the verdict is available, not just the number', () => {
  it('distinguishes a refused candidate from no candidate at all', () => {
    // `currentPriceFor` collapses both to null. The brief requires the
    // distinction to survive, because one offers the user a refresh and the
    // other has nothing to refresh.
    const refused = resolveCurrentPriceFor(null, 385.2, NOW)
    const nothing = resolveCurrentPriceFor(null, null, NOW)

    expect(refused.state).toBe('refused')
    expect(nothing.state).toBe('unavailable')
    expect(refused.state).not.toBe(nothing.state)
  })

  it('names the undated column in the refusal, rather than failing silently', () => {
    const refused = resolveCurrentPriceFor(null, 385.2, NOW)
    if (refused.state !== 'refused') throw new Error(`expected refused, got ${refused.state}`)
    // A person has to be able to act on this, so it must be a sentence about
    // the data and not a code.
    expect(refused.concern.length).toBeGreaterThan(10)
    expect(refused.concern.toLowerCase()).toMatch(/date|undated/)
  })

  it('carries the resolution’s provenance through to the projection', () => {
    const picked = currentPriceFor({ close: 497.12, date: at(0) }, null, NOW)!
    // Not asserted as a shape snapshot: these four fields are the ones a
    // surface needs to explain the figure, and none existed before A3.
    expect(picked.freshness).toBe('fresh')
    expect(picked.ageDays).toBe(0)
    // No provider states a currency for a `price_history_cache` row, and the
    // currency rules say a figure with no stated currency is a bare number.
    // Defaulting to USD here is the defect, so null is the assertion.
    expect(picked.currency).toBeNull()
    expect(picked.concern).toBeNull()
  })

  it('says what is wrong with a stale close instead of only flagging it', () => {
    const days = DAILY_CLOSE_POLICY.maxAgeMs / DAY + 3
    const picked = currentPriceFor({ close: 100, date: at(days) }, null, NOW)!
    expect(picked.freshness).toBe('stale')
    expect(picked.concern).not.toBeNull()
    expect(picked.concern!.length).toBeGreaterThan(10)
  })
})

describe('the ladder is the authority’s, not this module’s', () => {
  /**
   * These assert OUTPUTS this module has no code to produce. There is no
   * severity tier in `current-price.ts` and no `severely_stale` literal; the
   * only way the value can appear is delegation. That is the point: a future
   * edit that quietly reinstates a local ladder fails here rather than
   * passing because it happens to agree today.
   */
  it('reports the severe tier, which only the purpose policy defines', () => {
    const days = SEVERE_STALE_AFTER_MS / DAY + 10
    const picked = currentPriceFor({ close: 100, date: at(days) }, null, NOW)!
    expect(picked.freshness).toBe('severely_stale')
    // `valuation` labels rather than refuses at the severe tier -- a portfolio
    // with no value at all is useless -- so the number still comes through.
    expect(picked.price).toBe(100)
    expect(picked.stale).toBe(true)
  })

  it('a severely stale close is still ranked above the undated column', () => {
    const days = SEVERE_STALE_AFTER_MS / DAY + 10
    const picked = currentPriceFor({ close: 100, date: at(days) }, 385.2, NOW)!
    // Fitness, not recency of the WRITE: the asset column was written more
    // recently than this close and is still the worse evidence, because
    // nothing can date it.
    expect(picked.price).toBe(100)
    expect(picked.asOf).toBe(at(days))
  })

  it('counts age in days from the close date, not from when we read it', () => {
    const picked = currentPriceFor({ close: 100, date: at(9) }, null, NOW)!
    expect(picked.ageDays).toBe(9)
  })
})
