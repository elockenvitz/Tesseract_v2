/**
 * Which securities the nightly job asks the provider about.
 *
 * ── What was wrong ──────────────────────────────────────────────────────
 *
 * The job refreshed one population: symbols some book HOLDS. Measured against
 * production on 2026-12-10, that left 57 of 205 qualifying symbols with no
 * scheduled close -- 49 under active research coverage and 12 carrying an open
 * recommendation, held by nobody. A symbol with no close inside the app's
 * 10-day window does not render as stale; every price for it falls through to
 * the undated `assets.current_price`.
 *
 * ── Why a stub pager and not a source assertion ─────────────────────────
 *
 * The defect was an absent QUERY. Source text cannot show which populations
 * were asked for, or that the union deduplicates, or that a second page is
 * requested -- and the pagination bug this module inherits (a `limit` does not
 * defeat PostgREST's 1,000-row cap) was once invisible precisely because the
 * truncated answer happened to be correct. So the pager is injected and the
 * requests it receives are the assertion.
 */
import { describe, it, expect } from 'vitest'

import {
  collectRefreshSymbols,
  symbolFromRow,
  symbolsFromRows,
  REFRESH_SOURCES,
  REFRESH_SQL,
  OPEN_RECOMMENDATION_STATES,
  PAGE,
} from '../lib/refresh-population.mjs'

/** A row shaped as PostgREST returns a to-one embed. */
const row = (symbol, extra = {}) => ({
  assets: { symbol, current_symbol: null, lifecycle_status: 'active', ...extra },
})

describe('symbolFromRow', () => {
  it('takes the symbol, uppercased', () => {
    expect(symbolFromRow(row('msft'))).toBe('MSFT')
  })

  it('prefers current_symbol, because a renamed name still trades', () => {
    // SQ became XYZ. Fetching SQ returns 404 forever, which is how a held
    // name ended up with zero price rows.
    expect(symbolFromRow(row('SQ', { current_symbol: 'XYZ' }))).toBe('XYZ')
  })

  it('drops CASH_USD, which is a book line and not an instrument', () => {
    expect(symbolFromRow(row('CASH_USD'))).toBeNull()
  })

  it('drops a delisted name, because there is nothing to fetch', () => {
    expect(symbolFromRow(row('AVB', { lifecycle_status: 'delisted' }))).toBeNull()
  })

  it('keeps a name whose lifecycle_status is null rather than guessing', () => {
    // NULL is "unknown", not "delisted". Dropping these would silently stop
    // refreshing names nobody has classified yet.
    expect(symbolFromRow(row('ROKU', { lifecycle_status: null }))).toBe('ROKU')
  })

  it('reads the ARRAY embed shape as well as the object one', () => {
    // PostgREST returns an array when it resolves the relationship as
    // to-many, and which one you get depends on the foreign keys rather than
    // on the query. Silently unread, this empties the population.
    expect(
      symbolFromRow({ assets: [{ symbol: 'NVDA', lifecycle_status: 'active' }] }),
    ).toBe('NVDA')
  })

  it('survives a row with no asset at all', () => {
    expect(symbolFromRow({ assets: null })).toBeNull()
    expect(symbolFromRow({})).toBeNull()
    expect(symbolFromRow(null)).toBeNull()
  })
})

describe('symbolsFromRows', () => {
  it('deduplicates, so ten books holding MSFT is one symbol', () => {
    const rows = [row('MSFT'), row('msft'), row('MSFT'), row('AAPL')]
    expect([...symbolsFromRows(rows)].sort()).toEqual(['AAPL', 'MSFT'])
  })
})

describe('REFRESH_SOURCES', () => {
  it('asks for all three populations the policy names', () => {
    expect(REFRESH_SOURCES.map((s) => s.key)).toEqual([
      'held',
      'covered',
      'open_recommendation',
    ])
  })

  it('reads coverage and open recommendations, not only holdings', () => {
    const paths = REFRESH_SOURCES.map((s) => s.path).join(' ')
    expect(paths).toContain('portfolio_holdings')
    expect(paths).toContain('coverage')
    expect(paths).toContain('trade_queue_items')
  })

  it('filters recommendations to the states that are still open', () => {
    const recs = REFRESH_SOURCES.find((s) => s.key === 'open_recommendation')
    expect(recs.path).toContain('status=in.(')
    for (const state of OPEN_RECOMMENDATION_STATES) {
      expect(recs.path).toContain(state)
    }
    // `executed` is covered by the holdings population: the position exists.
    // The rest are resolved, and refreshing them buys nothing.
    for (const closed of ['executed', 'rejected', 'cancelled', 'deleted', 'archived']) {
      expect(OPEN_RECOMMENDATION_STATES).not.toContain(closed)
    }
  })

  it('embeds the asset, so no second request per symbol is needed', () => {
    for (const source of REFRESH_SOURCES) {
      expect(source.path).toContain('assets(symbol,current_symbol,lifecycle_status)')
    }
  })

  it('keeps the management-API statement on the same three populations', () => {
    // The two credential paths refreshing different universes is the exact
    // drift the write semantics already had to be corrected for.
    expect(REFRESH_SQL).toContain('portfolio_holdings')
    expect(REFRESH_SQL).toContain('coverage')
    expect(REFRESH_SQL).toContain('trade_queue_items')
    expect(REFRESH_SQL).toContain("<> 'CASH_USD'")
    expect(REFRESH_SQL).toContain("<> 'delisted'")
  })
})

describe('collectRefreshSymbols', () => {
  /** A pager that records what it was asked for and serves canned pages. */
  function stubPager(pagesByPath) {
    const asked = []
    return {
      asked,
      readPage: async (path, from, to) => {
        asked.push({ path, from, to })
        const pages = pagesByPath[path] ?? [[]]
        const index = Math.floor(from / PAGE)
        return pages[index] ?? []
      },
    }
  }

  const sources = [
    { key: 'held', path: 'held_path' },
    { key: 'covered', path: 'covered_path' },
    { key: 'open_recommendation', path: 'recs_path' },
  ]

  it('unions all three populations and deduplicates across them', async () => {
    const { readPage } = stubPager({
      held_path: [[row('MSFT'), row('AAPL')]],
      covered_path: [[row('MSFT'), row('TSLA')]],
      recs_path: [[row('NVDA')]],
    })

    const { symbols, perSource } = await collectRefreshSymbols(readPage, sources)

    expect(symbols).toEqual(['AAPL', 'MSFT', 'NVDA', 'TSLA'])
    expect(perSource).toEqual({ held: 2, covered: 2, open_recommendation: 1 })
  })

  it('finds a symbol that only coverage knows about', async () => {
    // The 49 covered-but-unheld names. Under the old single-population query
    // this returned nothing for them.
    const { readPage } = stubPager({
      held_path: [[row('MSFT')]],
      covered_path: [[row('ONLY_COVERED')]],
      recs_path: [[]],
    })

    const { symbols } = await collectRefreshSymbols(readPage, sources)
    expect(symbols).toContain('ONLY_COVERED')
  })

  it('finds a symbol that only an open recommendation knows about', async () => {
    const { readPage } = stubPager({
      held_path: [[row('MSFT')]],
      covered_path: [[]],
      recs_path: [[row('ONLY_RECOMMENDED')]],
    })

    const { symbols } = await collectRefreshSymbols(readPage, sources)
    expect(symbols).toContain('ONLY_RECOMMENDED')
  })

  it('asks for a second page when the first comes back full', async () => {
    const full = Array.from({ length: PAGE }, (_, i) => row(`S${i}`))
    const { readPage, asked } = stubPager({
      held_path: [full, [row('TAIL_SYMBOL')]],
      covered_path: [[]],
      recs_path: [[]],
    })

    const { symbols } = await collectRefreshSymbols(readPage, sources)

    expect(symbols).toContain('TAIL_SYMBOL')
    const heldRanges = asked.filter((a) => a.path === 'held_path')
    expect(heldRanges.map((a) => `${a.from}-${a.to}`)).toEqual([
      `0-${PAGE - 1}`,
      `${PAGE}-${2 * PAGE - 1}`,
    ])
  })

  it('keeps the other populations when one source fails', async () => {
    // Broadening from one query to three multiplies the ways this can break.
    // Losing 49 covered names for a night must not cost the 148 held ones.
    const readPage = async (path, from) => {
      if (path === 'covered_path') throw new Error('400 ambiguous embed')
      if (from > 0) return []
      return path === 'held_path' ? [row('MSFT')] : [row('NVDA')]
    }

    const { symbols, perSource, sourceErrors } = await collectRefreshSymbols(readPage, sources)

    expect(symbols).toEqual(['MSFT', 'NVDA'])
    expect(perSource.covered).toBeNull()
    expect(sourceErrors).toEqual(['covered: 400 ambiguous embed'])
  })

  it('fails the run when EVERY source fails', async () => {
    // No universe to refresh is not a quiet day; it is a broken query, and a
    // run that writes nothing must not report success.
    const readPage = async () => {
      throw new Error('401')
    }

    await expect(collectRefreshSymbols(readPage, sources)).rejects.toThrow(
      /every symbol source failed/,
    )
  })

  it('stops after one page when that page is short', async () => {
    const { readPage, asked } = stubPager({
      held_path: [[row('MSFT')]],
      covered_path: [[]],
      recs_path: [[]],
    })

    await collectRefreshSymbols(readPage, sources)
    expect(asked.filter((a) => a.path === 'held_path')).toHaveLength(1)
  })
})
