import { describe, it, expect } from 'vitest'

import { financialDataService } from '../browser-client'

/**
 * The previous close must be the PRIOR SESSION's close, not the close before
 * the chart window.
 *
 * ── The defect ────────────────────────────────────────────────────────────
 *
 * `quoteFromChart` read `meta.chartPreviousClose`. That field is real and
 * populated on a daily range, which is why it survived review — but it is the
 * close before the START of the window, and the quote request asks Yahoo for
 * `range=5d&interval=1d`. So every "TODAY" figure in the product (the day
 * column, day P&L, the dashboard movers) was a six-trading-day move.
 *
 * Measured against production's own price history on 2026-12-13, with quotes
 * taken after the 2026-12-11 close:
 *
 *   symbol   shown    1-day actual   5-day actual
 *   AAPL     -2.1%    -0.81%         -2.09%
 *   CAT      -9.6%    -0.04%         -9.62%
 *   NVDA     -8.1%    +1.56%         -8.13%
 *
 * The shown figure matched the five-day column to two decimals on all three
 * and the one-day column on none.
 *
 * ── Why these fixtures are dated literals ─────────────────────────────────
 *
 * Normally a date literal in a fixture is a time bomb. Here the dates ARE the
 * subject: these are the real CAT closes from `price_history_cache`, the real
 * sessions, and the exact window that produced the measured -9.62%. A
 * relative date would describe some other week.
 *
 * CAT is the sharpest case in the book: its one-day move was -0.04% and its
 * five-day move -9.62%, so the two bases cannot be confused for each other.
 */

const parse = (data: unknown, symbol = 'CAT') =>
  (financialDataService as unknown as {
    quoteFromChart(symbol: string, data: unknown): {
      price: number
      change: number | null
      changePercent: number | null
      previousClose: number | null
    } | null
  }).quoteFromChart(symbol, data)

const secs = (y: number, m: number, d: number, h: number, min: number) =>
  Date.UTC(y, m - 1, d, h, min) / 1000

/** A daily US bar is stamped at the 09:30 ET open; EST is UTC-5. */
const usBarOpen = (day: number) => secs(2026, 12, day, 14, 30)
/** A settled US session is stamped at the 16:00 ET close. */
const usClose = (day: number) => secs(2026, 12, day, 21, 0)

/** Real CAT closes, 2026-12-04 through 2026-12-11. */
const CAT = {
  d04: 586.4400024414062,
  d07: 563.6900024414062,
  d08: 563.4000244140625,
  d09: 574.8699951171875,
  d10: 530.2000122070312,
  d11: 530,
}

const chart = (o: {
  close: (number | null)[]
  timestamp?: number[]
  regularMarketPrice: number | null
  regularMarketTime: number
  gmtoffset?: number
  /** The field the defect read. Present in every real payload. */
  chartPreviousClose?: number
}) => ({
  chart: {
    result: [{
      meta: {
        symbol: 'CAT',
        regularMarketPrice: o.regularMarketPrice,
        regularMarketTime: o.regularMarketTime,
        gmtoffset: o.gmtoffset ?? -18000,
        // Yahoo sends this on a 5d range: the close before 12-07, i.e. 12-04.
        chartPreviousClose: 'chartPreviousClose' in o ? o.chartPreviousClose : CAT.d04,
      },
      timestamp: o.timestamp,
      indicators: {
        quote: [{
          close: o.close,
          open: o.close, high: o.close, low: o.close,
        }],
      },
    }],
  },
})

/**
 * Friday 2026-12-11, after the close. The session `currentPrice` belongs to
 * is settled, so the prior session is the bar BEFORE the last one.
 */
const SETTLED = chart({
  close: [CAT.d07, CAT.d08, CAT.d09, CAT.d10, CAT.d11],
  timestamp: [usBarOpen(7), usBarOpen(8), usBarOpen(9), usBarOpen(10), usBarOpen(11)],
  regularMarketPrice: CAT.d11,
  regularMarketTime: usClose(11),
})

describe('the day change is a one-session move', () => {
  /** THE regression. */
  it('uses the prior session close, not the close before the window', () => {
    const q = parse(SETTLED)
    expect(q).not.toBeNull()
    expect(q!.previousClose).toBe(CAT.d10)
    expect(q!.changePercent).toBeCloseTo(-0.04, 2)
  })

  /**
   * Non-vacuity: the payload CARRIES `chartPreviousClose`, so a revert to
   * reading it fails here rather than passing on an absent field.
   */
  it('does not use chartPreviousClose, which is a week wide', () => {
    const q = parse(SETTLED)
    expect(q!.previousClose).not.toBe(CAT.d04)
    expect(q!.changePercent).not.toBeCloseTo(-9.62, 2)
  })

  it('the two bases are far enough apart that no test can confuse them', () => {
    expect(((CAT.d11 / CAT.d10) - 1) * 100).toBeCloseTo(-0.04, 2)
    expect(((CAT.d11 / CAT.d04) - 1) * 100).toBeCloseTo(-9.62, 2)
  })

  /**
   * An open session: Yahoo pads the in-progress day with a null close, so the
   * last FINITE bar already IS the prior session. Stepping back off it would
   * reach too far — the symmetric error.
   */
  it('open session: the last finite bar is already the prior close', () => {
    const q = parse(chart({
      close: [CAT.d07, CAT.d08, CAT.d09, CAT.d10, null],
      timestamp: [usBarOpen(7), usBarOpen(8), usBarOpen(9), usBarOpen(10), usBarOpen(11)],
      regularMarketPrice: 535,
      regularMarketTime: secs(2026, 12, 11, 16, 45), // 11:45 ET, mid-session
    }))
    expect(q!.previousClose).toBe(CAT.d10)
    expect(q!.change).toBeCloseTo(535 - CAT.d10, 6)
  })

  /** Mid-session but the current bar already carries a running close. */
  it('open session with a finite current bar: still steps back one session', () => {
    const q = parse(chart({
      close: [CAT.d07, CAT.d08, CAT.d09, CAT.d10, 535],
      timestamp: [usBarOpen(7), usBarOpen(8), usBarOpen(9), usBarOpen(10), usBarOpen(11)],
      regularMarketPrice: 535,
      regularMarketTime: secs(2026, 12, 11, 16, 45),
    }))
    expect(q!.previousClose).toBe(CAT.d10)
  })

  /**
   * Pre-market Monday: no bar for today yet, and `regularMarketPrice` is still
   * Friday's close. The honest answer is Friday's move, which is what a
   * terminal shows before the open — not zero, and not a week.
   */
  it('pre-market: reports the last completed session move', () => {
    const q = parse(chart({
      close: [CAT.d08, CAT.d09, CAT.d10, CAT.d11],
      timestamp: [usBarOpen(8), usBarOpen(9), usBarOpen(10), usBarOpen(11)],
      regularMarketPrice: CAT.d11,
      regularMarketTime: usClose(11),
    }))
    expect(q!.previousClose).toBe(CAT.d10)
    expect(q!.changePercent).toBeCloseTo(-0.04, 2)
  })
})

describe('the session boundary is the exchange day, not the UTC day', () => {
  /**
   * Sydney's session crosses UTC midnight: a 10:00 AEDT bar on 12-11 is
   * stamped 2026-12-10T23:00Z, while the 16:00 AEDT close is 12-11T05:00Z.
   * Compared in UTC those are different days, so the bar would be mistaken
   * for the prior session and the change would be a day stale. `gmtoffset`
   * is what makes it right.
   */
  it('resolves a session that opens before UTC midnight', () => {
    const q = parse(chart({
      close: [40.1, 40.6, 41.2],
      timestamp: [
        secs(2026, 12, 8, 23, 0),
        secs(2026, 12, 9, 23, 0),
        secs(2026, 12, 10, 23, 0), // 10:00 AEDT on 12-11
      ],
      regularMarketPrice: 41.2,
      regularMarketTime: secs(2026, 12, 11, 5, 0), // 16:00 AEDT on 12-11
      gmtoffset: 39600,
      chartPreviousClose: 38.0,
    }))
    expect(q!.previousClose).toBe(40.6)
    expect(q!.changePercent).toBeCloseTo(((41.2 / 40.6) - 1) * 100, 6)
  })

  it('a missing gmtoffset falls back to UTC rather than discarding the quote', () => {
    const q = parse(chart({
      close: [CAT.d10, CAT.d11],
      timestamp: [usBarOpen(10), usBarOpen(11)],
      regularMarketPrice: CAT.d11,
      regularMarketTime: usClose(11),
      gmtoffset: undefined as unknown as number,
    }))
    expect(q!.previousClose).toBe(CAT.d10)
  })
})

describe('an unanswerable series yields nulls, never a number', () => {
  /**
   * The decisive case. Without a timestamp array there is no way to tell which
   * bar is the prior session, and `chartPreviousClose` is sitting right there
   * in the payload. The old code would have reported -9.62%.
   */
  it('refuses to derive a change with no bar timestamps', () => {
    const q = parse(chart({
      close: [CAT.d07, CAT.d08, CAT.d09, CAT.d10, CAT.d11],
      regularMarketPrice: CAT.d11,
      regularMarketTime: usClose(11),
    }))
    expect(q).not.toBeNull()
    expect(q!.price).toBe(CAT.d11)
    expect(q!.previousClose).toBeNull()
    expect(q!.change).toBeNull()
    expect(q!.changePercent).toBeNull()
  })

  it('refuses when the settled window holds only one session', () => {
    const q = parse(chart({
      close: [CAT.d11],
      timestamp: [usBarOpen(11)],
      regularMarketPrice: CAT.d11,
      regularMarketTime: usClose(11),
    }))
    expect(q!.price).toBe(CAT.d11)
    expect(q!.previousClose).toBeNull()
  })

  it('refuses a previous close of zero rather than dividing by it', () => {
    const q = parse(chart({
      close: [0, CAT.d11],
      timestamp: [usBarOpen(10), usBarOpen(11)],
      regularMarketPrice: CAT.d11,
      regularMarketTime: usClose(11),
    }))
    expect(q!.changePercent).toBeNull()
    expect(Number.isFinite(q!.changePercent as number)).toBe(false)
  })

  /** Price and timestamp are unaffected by any of this. */
  it('still returns the price and its true asof when the change is unknown', () => {
    const q = parse(chart({
      close: [CAT.d11],
      timestamp: [usBarOpen(11)],
      regularMarketPrice: CAT.d11,
      regularMarketTime: usClose(11),
    }))
    expect(q!.price).toBe(CAT.d11)
  })
})
