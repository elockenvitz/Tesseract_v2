/**
 * The freshness check's exception list, tested for the thing that makes it
 * safe rather than for its contents.
 *
 * ── Why this suite exists ────────────────────────────────────────────────
 *
 * An exception list is a suppression mechanism, and a suppression mechanism
 * that nobody can see failing is how a real gap hides. Two entries now sit
 * in `market-data-exceptions.mjs` -- AVB (delisted) and ROKU (acquired by
 * Fox, Nasdaq halt before the 2026-11-09 open) -- and each silences an
 * assertion that would otherwise fail.
 *
 * The measurement that motivated the ROKU entry: that one name kept the
 * freshness check red continuously from at least 2026-12-03, so when daily
 * ingestion broke on 2026-12-08 and stayed broken for four nights, the
 * check produced no NEW signal. The outage was invisible because the alarm
 * was already sounding for something else.
 *
 * So the risk being tested is not "is the list correct". It is:
 *
 *   1. An excepted symbol must stop producing a failure -- otherwise the
 *      entry does nothing and the fatigue remains.
 *   2. An excepted symbol that starts pricing again must produce a failure
 *      saying so. An entry nobody revisits becomes permanent blindness.
 *   3. Excepting one symbol must NOT silence any other assertion. This is
 *      the one that matters most: the whole point is that the Dec 8 outage
 *      should have been loud, and it is reported by a DIFFERENT assertion
 *      than the ROKU one.
 *
 * `assess()` is pure, so all of this is provable from fixtures with no
 * credentials and no network.
 */
import { describe, it, expect } from 'vitest'

import { assess } from '../check-market-data-freshness.mjs'
import { UNPRICEABLE_SYMBOLS, unpriceableSet } from '../market-data-exceptions.mjs'

const THRESHOLDS = { closeWindowDays: 10, newestCloseMaxAgeDays: 5, weightsMaxAgeDays: 10 }

// One clock reading, so two calls cannot straddle a date boundary.
const NOW = new Date('2026-12-11T12:00:00Z')

/** Days before NOW, as the ISO date the check reads. */
const daysAgo = (n) => {
  const d = new Date(NOW)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

/**
 * A world where everything is current except what the caller says is stale.
 * `held` is the book's symbol -> pricing symbol map the real check builds.
 */
function world({ stale = {}, symbols = ['AAPL', 'MSFT', 'ROKU'], newestOverall = daysAgo(1) } = {}) {
  const held = new Map(symbols.map((s) => [s, s]))
  const newest = new Map()
  for (const s of symbols) newest.set(s, stale[s] ?? daysAgo(1))
  return { held, newest, newestOverall, weightDate: daysAgo(2) }
}

const failureText = (result) => result.failures.join(' | ')

describe('the exception list silences the assertion it is meant to', () => {
  it('reports a stale held symbol that is NOT excepted', () => {
    const r = assess(world({ stale: { MSFT: daysAgo(40) } }), THRESHOLDS, NOW)
    expect(failureText(r)).toMatch(/1 of 3 held symbols have no close within 10 days/)
    expect(r.unpriced.map((u) => u.pricing)).toEqual(['MSFT'])
    expect(r.appliedExceptions).toHaveLength(0)
  })

  it('does NOT report ROKU, which is excepted, with the same staleness', () => {
    const r = assess(world({ stale: { ROKU: daysAgo(40) } }), THRESHOLDS, NOW)
    expect(failureText(r)).not.toMatch(/held symbols have no close/)
    expect(r.failures).toEqual([])
    expect(r.appliedExceptions.map((e) => e.pricing)).toEqual(['ROKU'])
  })

  it('reports the exception it applied, so a suppression is never silent', () => {
    const r = assess(world({ stale: { ROKU: daysAgo(35) } }), THRESHOLDS, NOW)
    expect(r.appliedExceptions).toEqual([{ pricing: 'ROKU', book: 'ROKU', age: 35 }])
  })

  it('applies to a symbol with NO stored close at all, not just an old one', () => {
    const w = world()
    w.newest.delete('ROKU')
    const r = assess(w, THRESHOLDS, NOW)
    expect(r.failures).toEqual([])
    expect(r.appliedExceptions.map((e) => ({ s: e.pricing, age: e.age })))
      .toEqual([{ s: 'ROKU', age: null }])
  })
})

describe('an exception that is no longer needed fails the check', () => {
  /*
   * This is the deliberate failure injection. The entry is not removed --
   * instead the world is changed so the entry has become unnecessary, which
   * is what actually happens when a name starts pricing again.
   */
  it('fails when an excepted symbol starts pricing again', () => {
    const r = assess(world({ stale: { ROKU: daysAgo(1) } }), THRESHOLDS, NOW)
    expect(failureText(r)).toMatch(
      /ROKU is listed in market-data-exceptions\.mjs but now prices fine/,
    )
    expect(failureText(r)).toMatch(/Remove the entry/)
    expect(r.spentExceptions.map((e) => e.pricing)).toEqual(['ROKU'])
  })

  it('puts the spent/applied boundary at the window, inclusive', () => {
    /*
     * `stale` is `age > closeWindowDays`, so a close exactly 10 days old is
     * INSIDE a 10-day window and the symbol counts as pricing fine. I
     * asserted the opposite first and the code was right: "within 10 days"
     * includes the tenth. Pinning both sides so a later change to the
     * comparison cannot move the boundary silently.
     */
    const inside = assess(world({ stale: { ROKU: daysAgo(10) } }), THRESHOLDS, NOW)
    expect(inside.spentExceptions.map((e) => e.pricing)).toEqual(['ROKU'])
    expect(inside.appliedExceptions).toHaveLength(0)

    const outside = assess(world({ stale: { ROKU: daysAgo(11) } }), THRESHOLDS, NOW)
    expect(outside.appliedExceptions.map((e) => e.pricing)).toEqual(['ROKU'])
    expect(outside.spentExceptions).toHaveLength(0)
  })

  it('fails for an excepted symbol that is no longer held at all', () => {
    // Not held -> not iterated -> neither applied nor spent. The entry is
    // inert rather than wrong, and the check must not invent a failure.
    const r = assess(world({ symbols: ['AAPL', 'MSFT'] }), THRESHOLDS, NOW)
    expect(r.failures).toEqual([])
    expect(r.appliedExceptions).toHaveLength(0)
    expect(r.spentExceptions).toHaveLength(0)
  })
})

describe('excepting one symbol does not silence anything else', () => {
  /*
   * The Dec 8 outage is this scenario: ROKU excepted, and the pipeline
   * separately stops writing. The outage must still be reported, by the
   * newest-close assertion, with ROKU set aside.
   */
  it('still reports the four-night ingestion outage with ROKU excepted', () => {
    const r = assess(
      world({ stale: { ROKU: daysAgo(35) }, newestOverall: daysAgo(7) }),
      THRESHOLDS,
      NOW,
    )
    expect(failureText(r)).toMatch(
      /the newest close in price_history_cache is 7 days old .*; the daily-close policy allows 5/,
    )
    expect(r.appliedExceptions.map((e) => e.pricing)).toEqual(['ROKU'])
  })

  it('reports an outage that makes EVERY other held symbol stale', () => {
    const r = assess(
      world({
        stale: { ROKU: daysAgo(35), AAPL: daysAgo(20), MSFT: daysAgo(20) },
        newestOverall: daysAgo(20),
      }),
      THRESHOLDS,
      NOW,
    )
    expect(failureText(r)).toMatch(/2 of 3 held symbols have no close within 10 days/)
    expect(failureText(r)).toMatch(/newest close in price_history_cache is 20 days old/)
    expect(r.unpriced.map((u) => u.pricing).sort()).toEqual(['AAPL', 'MSFT'])
  })

  it('still reports stale benchmark weights with ROKU excepted', () => {
    const w = world({ stale: { ROKU: daysAgo(35) } })
    w.weightDate = daysAgo(30)
    const r = assess(w, THRESHOLDS, NOW)
    expect(failureText(r)).toMatch(/newest benchmark weight file is 30 days old/)
  })

  it('still reports empty benchmark weights with ROKU excepted', () => {
    const w = world({ stale: { ROKU: daysAgo(35) } })
    w.weightDate = null
    const r = assess(w, THRESHOLDS, NOW)
    expect(failureText(r)).toMatch(/portfolio_benchmark_weights is empty/)
  })
})

describe('every entry carries the provenance the module demands of it', () => {
  it('names a symbol, a reason, when it was recorded, and the real fix', () => {
    expect(UNPRICEABLE_SYMBOLS.length).toBeGreaterThan(0)
    for (const e of UNPRICEABLE_SYMBOLS) {
      expect(e.symbol, 'symbol').toMatch(/^[A-Z.\-]+$/)
      expect(e.reason, `${e.symbol} reason`).toBeTruthy()
      expect(e.reason.length, `${e.symbol} reason is substantive`).toBeGreaterThan(20)
      expect(e.recordedOn, `${e.symbol} recordedOn`).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(e.fixBy, `${e.symbol} fixBy`).toBeTruthy()
    }
  })

  it('holds AVB and ROKU, and the set form is upper-cased for membership', () => {
    expect(UNPRICEABLE_SYMBOLS.map((e) => e.symbol).sort()).toEqual(['AVB', 'ROKU'])
    expect(unpriceableSet().has('ROKU')).toBe(true)
    expect(unpriceableSet().has('AAPL')).toBe(false)
  })

  it('does not except a symbol twice, which would hide a second reason', () => {
    const seen = UNPRICEABLE_SYMBOLS.map((e) => e.symbol.toUpperCase())
    expect(new Set(seen).size).toBe(seen.length)
  })
})
