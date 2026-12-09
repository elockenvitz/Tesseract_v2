/**
 * A price presented as "now" must be recent, and must say when it was.
 *
 * ── The defect ───────────────────────────────────────────────────────────
 *
 * Ideas rendered the newest close in its cache as a bold "SPOT" with no date
 * beside it. An undated MSFT $450.00 sat next to a dated, sourced header, and
 * $450 was not what MSFT traded at -- it was simply the last close anyone had
 * stored for it.
 *
 * `SPOT_WINDOW_DAYS = 10` had guarded this. It shipped in 98e6a0e1 and was
 * later deleted, leaving its doc comment orphaned above an unrelated
 * constant -- so the comment kept describing a rule that no longer existed.
 *
 * Then the query window grew, for a good reason: since-open has to measure
 * from the day an idea was written, so the floor moved back to the oldest
 * idea on screen, and the detail read uses `HISTORY_DAYS = 400`. Correct for
 * a SERIES, no bound at all on freshness. The two changes were individually
 * reasonable and together put a year-old price on screen labelled as today's.
 *
 * The module header never stopped promising the opposite -- a name with no
 * recent close "falls back to the claim, never to a stale price dressed up as
 * today's".
 *
 * ── What is asserted ─────────────────────────────────────────────────────
 *
 * Behaviour of the resolver, both directions. A gate that returned null for
 * everything would satisfy only half of these.
 */

import { describe, it, expect } from 'vitest'
import { spotFromSeries } from '../useDesktopIdeas'

/* One clock reading. Two `Date.now()` calls a millisecond apart can straddle
   a day boundary, which only ever reds CI. */
const NOW = Date.parse('2026-12-09T15:00:00Z')
const daysBefore = (n: number) =>
  new Date(NOW - n * 86_400_000).toISOString().slice(0, 10)

const series = (...offsets: number[]) =>
  offsets
    .slice()
    .sort((a, b) => b - a)
    .map(d => ({ date: daysBefore(d), close: 100 + d }))

describe('spot is only spot if it is recent', () => {
  it('accepts today’s close', () => {
    const got = spotFromSeries(series(0), NOW)
    expect(got).not.toBeNull()
    expect(got!.spotAsOf).toBe(daysBefore(0))
  })

  it('accepts a close across a long weekend plus a holiday', () => {
    // The gap a working cache can actually produce, which is what the window
    // is sized for. Four days must not be treated as stale.
    expect(spotFromSeries(series(12, 8, 4), NOW)).not.toBeNull()
  })

  it('accepts the oldest close still inside the window', () => {
    expect(spotFromSeries(series(10), NOW)).not.toBeNull()
  })

  it('REFUSES one day past the window, rather than rounding in its favour', () => {
    expect(spotFromSeries(series(11), NOW)).toBeNull()
  })

  it('REFUSES a close from a year ago, which HISTORY_DAYS=400 permits', () => {
    // The detail read's floor is 400 days. Without this gate, that close was
    // the "spot" -- this is the MSFT $450.00 case directly.
    expect(spotFromSeries(series(365), NOW)).toBeNull()
  })

  it('REFUSES a stale newest close even when the series is long and dense', () => {
    // Plenty of history is not freshness. A name whose ingest stopped three
    // months ago has a rich series and no current price.
    expect(spotFromSeries(series(120, 121, 122, 123, 124, 125), NOW)).toBeNull()
  })

  it('judges the NEWEST close, not the first in the array', () => {
    // The series is built oldest-first everywhere in this hook. Reading the
    // wrong end would call a fresh name stale and a stale name fresh.
    const oldestFirst = [
      { date: daysBefore(200), close: 10 },
      { date: daysBefore(1), close: 20 },
    ]
    const got = spotFromSeries(oldestFirst, NOW)
    expect(got).not.toBeNull()
    expect(got!.spot).toBe(20)
    expect(got!.spotAsOf).toBe(daysBefore(1))
  })
})

describe('the price and its date are inseparable', () => {
  it('never returns a price without the date it was observed', () => {
    const got = spotFromSeries(series(2), NOW)
    expect(got).not.toBeNull()
    // The whole point. If this can ever be undefined while `spot` is set, the
    // interface is back to printing a price with nothing to date it.
    expect(typeof got!.spotAsOf).toBe('string')
    expect(got!.spotAsOf).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('reports the date of the close it actually used', () => {
    const got = spotFromSeries(series(9, 3), NOW)
    expect(got!.spot).toBe(103)
    expect(got!.spotAsOf).toBe(daysBefore(3))
  })
})

describe('malformed input refuses instead of guessing', () => {
  it('returns null for an empty series', () => {
    expect(spotFromSeries([], NOW)).toBeNull()
  })

  it('returns null for an unparseable date rather than treating it as now', () => {
    // A date that does not parse must not become "fresh" by default. Failing
    // open here would reintroduce the whole defect for any malformed row.
    expect(spotFromSeries([{ date: 'not-a-date', close: 100 }], NOW)).toBeNull()
  })
})
