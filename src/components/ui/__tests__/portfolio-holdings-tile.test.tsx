/**
 * The rendered holdings tile, against several snapshot dates.
 *
 * ── Why a rendered test and not only a reducer test ─────────────────────
 *
 * `currentHoldings` was already correct and already had callers. The defect
 * was that two surfaces did not call it: they ordered by date and rendered
 * one card per ROW. A unit test on the reducer cannot see that, which is why
 * this one mounts the component and reads what a PM would read.
 *
 * The fixture is the production shape measured on 30 Nov 2026: Global Equity
 * Core holds AAPL at 21,701 shares dated the 29th and 8,138 dated the 30th,
 * after the trim settled, and Concentrated Quality holds the same name on
 * both dates at an unchanged 4,100. Before this change the tile drew FOUR
 * cards -- Global Equity Core twice at $6,000,109 and $2,250,076, as two
 * concurrent positions in one book.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

/** Rows exactly as PostgREST returns them for `.order('date', desc)`. */
const ROWS = [
  {
    portfolio_id: 'p-gec', asset_id: 'a-aapl', shares: 8138, price: 276.49,
    cost: 276.49, date: '2026-11-30', updated_at: '2026-11-30T18:14:33Z',
    portfolios: { name: 'Global Equity Core' },
  },
  {
    portfolio_id: 'p-cq', asset_id: 'a-aapl', shares: 4100, price: 276.49,
    cost: 251.10, date: '2026-11-30', updated_at: '2026-11-30T18:14:33Z',
    portfolios: { name: 'Concentrated Quality' },
  },
  {
    portfolio_id: 'p-gec', asset_id: 'a-aapl', shares: 21701, price: 276.49,
    cost: 276.49, date: '2026-11-29', updated_at: '2026-11-29T21:02:11Z',
    portfolios: { name: 'Global Equity Core' },
  },
  {
    portfolio_id: 'p-cq', asset_id: 'a-aapl', shares: 4100, price: 276.49,
    cost: 251.10, date: '2026-11-29', updated_at: '2026-11-29T21:02:11Z',
    portfolios: { name: 'Concentrated Quality' },
  },
]

const db = vi.hoisted(() => ({
  rows: [] as unknown[],
  /** Every op the query recorded, so the ORDER can be asserted on. */
  ops: [] as Array<[string, unknown[]]>,
}))

vi.mock('../../../lib/supabase', () => ({
  supabase: {
    from: () => {
      const chain: Record<string, unknown> = {}
      for (const op of ['select', 'eq', 'order', 'in', 'limit', 'gt', 'is', 'not']) {
        chain[op] = (...args: unknown[]) => { db.ops.push([op, args]); return chain }
      }
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: db.rows, error: null }).then(resolve)
      return chain
    },
  },
}))

import { ContentTile } from '../ContentTile'

const TILE = {
  id: 't-1',
  tile_type: 'portfolio_holdings',
  title: 'Portfolio Holdings',
  configuration: {},
  sort_order: 0,
  is_enabled: true,
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ContentTile tile={TILE} assetId="a-aapl" assetSymbol="AAPL" />
    </QueryClientProvider>,
  )
}

const books = () => screen.getAllByTestId('portfolio-holdings-tile')[0]!
  .querySelectorAll('[data-slot="holdings-tile-book"]')

beforeEach(() => {
  db.rows = ROWS
  db.ops = []
})

describe('four snapshot rows across two books', () => {
  it('draws one card per book, not one per snapshot', async () => {
    mount()
    await waitFor(() => expect(books()).toHaveLength(2))
  })

  it('shows each book exactly once', async () => {
    mount()
    await waitFor(() => expect(books()).toHaveLength(2))
    expect(screen.getAllByText('Global Equity Core')).toHaveLength(1)
    expect(screen.getAllByText('Concentrated Quality')).toHaveLength(1)
  })

  /**
   * The same claim stated without reference to any new test id.
   *
   * Deliberately redundant with the two cases above. Every `data-testid` and
   * `data-slot` in this file arrived with the fix, so a case that waits on
   * one fails against the old component for the WRONG reason -- "id not
   * found" rather than "the book is drawn twice". This one reads only the
   * book's name and the share count, both of which the old component
   * rendered, so it fails with the actual symptom: two Global Equity Core
   * lines, one of them 21,701 shares.
   */
  it('names a book once and never shows a superseded share count', async () => {
    mount()
    await waitFor(() =>
      expect(screen.queryAllByText('Concentrated Quality').length).toBeGreaterThan(0),
    )
    expect(screen.queryAllByText('Global Equity Core')).toHaveLength(1)
    expect(screen.queryAllByText('21,701 shares')).toHaveLength(0)
  })

  it('shows the NEWEST share count, after the trim settled', async () => {
    mount()
    await waitFor(() => expect(books()).toHaveLength(2))
    expect(screen.getByText('8,138 shares')).toBeTruthy()
    /* The superseded snapshot, which used to render as a live position. */
    expect(screen.queryByText('21,701 shares')).toBeNull()
  })

  it('values the position off the current share count', async () => {
    mount()
    await waitFor(() => expect(books()).toHaveLength(2))
    const gec = [...books()].find(
      el => el.getAttribute('data-portfolio-id') === 'p-gec',
    )!
    // 8,138 x 276.49
    expect(gec.textContent).toContain('$2,250,076')
    // 21,701 x 276.49 -- the stale snapshot's value.
    expect(gec.textContent).not.toContain('$6,000,109')
  })

  it('renders average cost per share rather than cost divided by shares', async () => {
    mount()
    await waitFor(() => expect(books()).toHaveLength(2))
    const cq = [...books()].find(
      el => el.getAttribute('data-portfolio-id') === 'p-cq',
    )!
    expect(cq.textContent).toContain('$251')
    /* `cost / shares` was 251.10 / 4100 = $0.06, formatted to $0. */
    expect(cq.textContent).not.toMatch(/Avg Cost\s*\$0\b/)
  })

  it('dates each line by its snapshot, not by the row write time', async () => {
    mount()
    await waitFor(() => expect(books()).toHaveLength(2))
    expect(books()[0]!.textContent).toContain('Position as of')
  })

  it('asks the database for newest-first order, which the reduction requires', async () => {
    mount()
    await waitFor(() => expect(books()).toHaveLength(2))
    const order = db.ops.find(([op]) => op === 'order')
    expect(order?.[1][0]).toBe('date')
    expect(order?.[1][1]).toMatchObject({ ascending: false })
  })
})

describe('a book whose share count did not change', () => {
  it('still draws one card, not one per identical snapshot', async () => {
    db.rows = ROWS.filter(r => r.portfolio_id === 'p-cq')
    mount()
    await waitFor(() => expect(books()).toHaveLength(1))
    expect(screen.getAllByText('4,100 shares')).toHaveLength(1)
  })
})

describe('a single snapshot date', () => {
  it('is unchanged by the reduction', async () => {
    db.rows = ROWS.filter(r => r.date === '2026-11-30')
    mount()
    await waitFor(() => expect(books()).toHaveLength(2))
  })
})

describe('no rows', () => {
  it('says so instead of rendering an empty card', async () => {
    db.rows = []
    mount()
    await waitFor(() =>
      expect(screen.getByText('No portfolio holdings found')).toBeTruthy(),
    )
  })
})
