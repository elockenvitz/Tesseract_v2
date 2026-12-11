/**
 * The nightly price writer must not send a close the table already has.
 *
 * ── Why this exists, with the measurement ───────────────────────────────
 *
 * `price_history_cache` enforces uniqueness with
 *
 *   unique index price_history_cache_symbol_date_basis_key
 *     on price_history_cache (symbol, date, coalesce(price_basis, 'unknown'))
 *
 * and an EXPRESSION key cannot be named as a PostgREST conflict target. Two
 * successive attempts to work around that failed, and both failed the same
 * way -- by assuming something about what PostgREST generates:
 *
 *   1. `on_conflict=symbol,date` -> 42P10, no matching constraint.
 *   2. `resolution=ignore-duplicates` with NO target, on the belief that it
 *      emits a bare `ON CONFLICT DO NOTHING`. It does not. Run 48770847230
 *      on 2026-12-11T11:12 UTC returned
 *      `409 23505 ... Key (symbol, date, COALESCE(price_basis,'unknown'))
 *      =(A, 2025-12-11, unknown) already exists`
 *      on the first write of the run, taking all 205 symbols with it.
 *
 * So the duplicate is removed before the insert, and these tests cover that
 * removal rather than any belief about the database's tolerance.
 */
import { describe, it, expect } from 'vitest'

import { collectStoredDates, missingDates } from '../lib/price-cache-write.mjs'

const bar = (date, close) => ({ symbol: 'AAPL', date, close, source: 'yahoo_chart_v8' })

describe('missingDates', () => {
  it('drops the bars already stored and keeps the rest', () => {
    const rows = [bar('2026-12-08', 1), bar('2026-12-09', 2), bar('2026-12-10', 3)]
    const stored = new Set(['2026-12-08', '2026-12-10'])

    expect(missingDates(rows, stored).map(r => r.date)).toEqual(['2026-12-09'])
  })

  it('sends everything when the table has nothing for the symbol', () => {
    const rows = [bar('2026-12-08', 1), bar('2026-12-09', 2)]

    expect(missingDates(rows, new Set())).toHaveLength(2)
  })

  it('sends nothing when every bar is stored -- the run that used to 409', () => {
    const rows = [bar('2026-12-08', 1), bar('2026-12-09', 2)]
    const stored = new Set(['2026-12-08', '2026-12-09'])

    expect(missingDates(rows, stored)).toEqual([])
  })

  it('does not mutate the rows it was given', () => {
    const rows = [bar('2026-12-08', 1)]
    missingDates(rows, new Set(['2026-12-08']))

    expect(rows).toHaveLength(1)
  })
})

describe('collectStoredDates', () => {
  it('asks for the symbol and the date window, and nothing wider', async () => {
    const asked = []
    await collectStoredDates(
      async path => {
        asked.push(path)
        return []
      },
      'AAPL',
      '2025-12-11',
      '2026-12-11',
    )

    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('symbol=eq.AAPL')
    expect(asked[0]).toContain('date=gte.2025-12-11')
    expect(asked[0]).toContain('date=lte.2026-12-11')
    expect(asked[0]).toContain('select=date')
  })

  it('escapes a symbol that would otherwise break the query', async () => {
    const asked = []
    await collectStoredDates(
      async path => {
        asked.push(path)
        return []
      },
      'BRK.B&x=1',
      '2026-01-01',
      '2026-12-31',
    )

    expect(asked[0]).toContain('symbol=eq.BRK.B%26x%3D1')
  })

  it('pages past the first 1,000 rows instead of truncating', async () => {
    // The trap this covers: PostgREST caps a response at 1,000 rows, and
    // `--range=5y` is about 1,260 trading days for one symbol. A single GET
    // would return 1,000, the missing 260 would read as gaps, and the writer
    // would send duplicates again -- in the one case nobody runs by hand.
    const full = Array.from({ length: 1000 }, (_, i) => ({ date: `page1-${i}` }))
    const tail = Array.from({ length: 260 }, (_, i) => ({ date: `page2-${i}` }))
    const pages = [full, tail]
    const offsets = []

    const dates = await collectStoredDates(
      async path => {
        offsets.push(path.match(/offset=(\d+)/)[1])
        return pages.shift() ?? []
      },
      'AAPL',
      '2021-12-11',
      '2026-12-11',
    )

    expect(offsets).toEqual(['0', '1000'])
    expect(dates.size).toBe(1260)
    expect(dates.has('page2-259')).toBe(true)
  })

  it('stops after one request when the first page is short', async () => {
    let calls = 0
    const dates = await collectStoredDates(
      async () => {
        calls += 1
        return [{ date: '2026-12-10' }]
      },
      'AAPL',
      '2026-12-01',
      '2026-12-11',
      1000,
    )

    expect(calls).toBe(1)
    expect([...dates]).toEqual(['2026-12-10'])
  })

  it('stops on an exactly-full final page rather than looping forever', async () => {
    const pages = [[{ date: 'a' }, { date: 'b' }], []]
    let calls = 0

    const dates = await collectStoredDates(
      async () => {
        calls += 1
        return pages.shift() ?? []
      },
      'AAPL',
      '2026-12-01',
      '2026-12-11',
      2,
    )

    expect(calls).toBe(2)
    expect(dates.size).toBe(2)
  })

  it('surfaces a read failure instead of treating it as "nothing stored"', async () => {
    await expect(
      collectStoredDates(
        async () => {
          throw new Error('read failed: 503')
        },
        'AAPL',
        '2026-12-01',
        '2026-12-11',
      ),
    ).rejects.toThrow('read failed: 503')
  })
})
