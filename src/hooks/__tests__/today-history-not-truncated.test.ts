/**
 * Today's price history must arrive whole.
 *
 * ── The failure this exists to stop ──────────────────────────────────────
 *
 * PostgREST answers at most 1000 rows. This hook asked for every surfaced
 * name's history in one `.in('symbol', symbols)` query ordered by date
 * ASCENDING, so past five names the response hit the cap and the rows it
 * dropped were the newest ones.
 *
 * Measured against production on 2026-10-27: five symbols x 258 closes =
 * 1290 rows available, 1000 returned, last visible close 2026-07-10 against
 * a real last close of 2026-10-01. Nothing errored. `spot` was simply the
 * price from twelve weeks earlier, and every figure derived from it was
 * computed to that date:
 *
 *   symbol   Today printed   the truth
 *   AAPL     +21.8%          +27.6%
 *   AMZN      +8.4%           +9.7%
 *   NKE      -19.0%          -35.8%
 *   TSLA      +7.1%           -7.0%     <- wrong sign
 *   WMT       +6.4%           -2.6%     <- wrong sign
 *
 * A user clicked a tile saying TSLA was up 7% and landed on an asset page
 * saying it was down 7%, because that page queries one symbol at a time and
 * never hit the cap.
 *
 * So the property under test is not "the numbers are right" -- that is the
 * database's answer, not this hook's. It is the two structural facts that
 * make a right answer possible: no request can reach the cap, and if one
 * ever does the hook says so instead of returning a shortened window.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

/*
 * ONE clock reading, and fixture dates expressed as ages against it.
 *
 * These rows used to carry literal `2026-01-NN` dates. The hook filters by
 * `HISTORY_DAYS` relative to now, so once real time moved far enough past
 * January 2026 every fixture row fell outside the window, the mock returned
 * rows the code then discarded, and the assertion saw `[]` instead of 14.
 *
 * It had not fired yet. `npm run guard:dates` found it by running the suite
 * 400 days ahead -- a latent bomb with the same shape as the two that went
 * off on 2026-12-09 and blocked every open PR.
 *
 * One reading rather than a `Date.now()` per row, because two readings a few
 * milliseconds apart can straddle a day boundary and produce a 1ms race that
 * only ever reds CI.
 */
const CLOCK = Date.now()
const dayString = (daysBack: number) =>
  new Date(CLOCK - daysBack * 86_400_000).toISOString().slice(0, 10)

/** Every `.in('symbol', [...])` group this hook asked for, in order. */
let asked: string[][]
/** How many rows the mocked table returns per request. */
let rowsPerRequest: number

/** The slice of the query builder this hook actually calls, and no more. */
interface Builder {
  select: () => Builder
  gte: () => Builder
  in: (col: string, group: string[]) => Builder
  order: () => Promise<{ data: { symbol: string; date: string; close: number }[]; error: null }>
}

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: () => {
      const builder: Builder = {
        select: () => builder,
        gte: () => builder,
        order: () => Promise.resolve({
          data: Array.from({ length: rowsPerRequest }, (_, i) => ({
            symbol: asked[asked.length - 1][0],
            date: dayString(i % 28),
            close: 100 + i,
          })),
          error: null,
        }),
        in: (_col: string, group: string[]) => { asked.push(group); return builder },
      }
      return builder
    },
  },
}))

const { fetchHistory, CHUNK, ROW_CAP, HISTORY_DAYS } = await import('../useTodayEnrichment')
const { __resetCoalescer } = await import('../../lib/market-data/closes-coalescer')

/*
 * ── Why the coalescer is reset between these cases ────────────────────────
 *
 * `fetchDailyCloses` now coalesces: a symbol already fetched at an
 * equal-or-greater depth inside the hold window is served from what is held,
 * without reaching the table. In the application that is correct -- held rows
 * exist only because a chunk-guaranteed request returned them, so a held
 * answer cannot be a truncated one.
 *
 * But every case below counts requests AT THE TABLE, and the hold is module
 * state that outlives a test. Without this reset, cases after the first asked
 * for symbols the first had already held, `asked` stayed empty, and three
 * cases failed -- including `refuses a full page`, which resolved from the
 * hold instead of reaching the mock that returns a full page. A truncation
 * guard that a previous test's leftovers can satisfy is not a guard, so the
 * hold is cleared and each case faces the table itself.
 */
beforeEach(() => { asked = []; rowsPerRequest = 10; __resetCoalescer() })

describe('Today asks for price history in windows that cannot be truncated', () => {
  it('is sized so a close on every calendar day still fits under the cap', () => {
    /*
     * The arithmetic the whole fix rests on. Raising HISTORY_DAYS without
     * re-deriving CHUNK is exactly how this regresses, and it regresses
     * silently -- which is why it is asserted rather than commented.
     */
    expect(CHUNK * HISTORY_DAYS).toBeLessThan(ROW_CAP)
  })

  it('never puts more than CHUNK symbols in one request', async () => {
    await fetchHistory(['AAPL', 'AMZN', 'NKE', 'TSLA', 'WMT', 'TGT'], '2025-09-23')
    expect(asked.length).toBeGreaterThan(1)
    for (const group of asked) expect(group.length).toBeLessThanOrEqual(CHUNK)
  })

  it('asks for every symbol exactly once', async () => {
    const symbols = ['AAPL', 'AMZN', 'NKE', 'TSLA', 'WMT', 'TGT']
    await fetchHistory(symbols, '2025-09-23')
    expect(asked.flat().sort()).toEqual([...symbols].sort())
  })

  it('refuses a full page instead of returning a shortened window', async () => {
    // The silent failure, made loud. A response AT the cap is a response
    // missing its most recent rows, and a chart drawn from it states a price
    // move that ended weeks ago.
    rowsPerRequest = ROW_CAP
    await expect(fetchHistory(['AAPL', 'AMZN'], '2025-09-23')).rejects.toThrow(/truncated/)
  })

  it('returns every row it was given', async () => {
    rowsPerRequest = 7
    const rows = await fetchHistory(['AAPL', 'AMZN', 'NKE', 'TSLA'], '2025-09-23')
    expect(rows).toHaveLength(7 * asked.length)
  })
})
