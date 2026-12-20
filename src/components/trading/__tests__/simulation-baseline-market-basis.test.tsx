/**
 * What `CreateSimulationModal` PERSISTS as a simulation baseline.
 *
 * ── The defect this gates ─────────────────────────────────────────────────
 *
 * The modal built its baseline inline:
 *
 *     const value = (h.shares || 0) * (h.price || 0)
 *
 * `h` is a `select *` row from `portfolio_holdings`, so `h.price` is the
 * CARRYING price. `buildBaselineHoldings` -- written to fix this exact
 * arithmetic in `SimulationPage` -- was never wired into this modal, so every
 * weight frozen into `simulations.baseline_holdings` was computed on cost.
 *
 * That record is PERSISTED, not merely displayed, and the weights in it are
 * what a PM reads while sizing a simulated trade. A position reading 10.39%
 * at cost and 7.70% at market produces a different target from the same
 * instruction, which is the same failure mode as the decision path arriving
 * by a different door.
 *
 * ── Why this test renders the component ───────────────────────────────────
 *
 * Asserting that `buildBaselineHoldings` is correct proves nothing about this
 * modal -- the function was already correct and already tested while the
 * modal ignored it. The only honest assertion is against the payload that
 * reaches the `simulations` insert, so that is what is captured here.
 *
 * `fetchBookMarks`, `buildBaselineHoldings` and `markFor` all run for real.
 * Only the network boundary is mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const PORTFOLIO = 'pf-1'

/** Carrying price far from the close, so the two bases cannot be confused. */
const NFLX_SHARES = 100_986
const NFLX_CARRYING = 96.15
const NFLX_CLOSE = 60.63

const AAPL_SHARES = 55_367
const AAPL_CARRYING = 250.42
const AAPL_CLOSE = 328.9949951171875

/** What the market basis gives. */
const NFLX_MKT = NFLX_SHARES * NFLX_CLOSE
const AAPL_MKT = AAPL_SHARES * AAPL_CLOSE
const MKT_TOTAL = NFLX_MKT + AAPL_MKT

/** What the carrying basis gave, i.e. the defect. */
const NFLX_COST = NFLX_SHARES * NFLX_CARRYING
const AAPL_COST = AAPL_SHARES * AAPL_CARRYING
const COST_TOTAL = NFLX_COST + AAPL_COST

/** The shape this test actually asserts against, rather than `any`. */
interface InsertedBaselineRow {
  symbol: string
  shares: number
  price: number
  value: number
  weight: number
}
interface InsertedSimulation {
  baseline_holdings: InsertedBaselineRow[]
  baseline_total_value: number
}
const state = vi.hoisted(() => ({
  /*
   * Payload captured at the `simulations` insert.
   *
   * Typed as the untyped thing it actually is. The mock's `insert` receives an
   * arbitrary `Record<string, unknown>` from the component -- it has no
   * knowledge of the shape -- so declaring the precise shape HERE was a lie
   * that cost a TS2739 at the assignment, and the narrowing it was meant to
   * provide already lives in `captured()` one function below.
   *
   * Nothing is weakened by this: every assertion reads through `captured()`,
   * which still asserts the precise `InsertedSimulation` shape, and the two
   * tests that only check "did anything get inserted" compare against null.
   */
  inserted: null as Record<string, unknown> | null,
  /** Closes the mocked market-data reader returns. */
  closes: new Map<string, { close: number; date: string }>(),
  holdings: [] as Record<string, unknown>[],
}))

/*
 * Narrow once, so each test reads the payload without repeating the guard.
 *
 * This CHECKS rather than casts. `state.inserted` is whatever the component
 * handed the mocked `insert`, so a cast would assert the shape instead of
 * establishing it — and would hide the one failure that matters most here: a
 * simulation persisted with no baseline at all, or with the baseline under a
 * different key. That failure would otherwise surface as `undefined` deep in an
 * expectation, reading like a wrong number rather than a missing field.
 */
function captured(): InsertedSimulation {
  const row = state.inserted
  if (!row) throw new Error('no simulation was inserted')
  if (!Array.isArray(row.baseline_holdings)) {
    throw new Error(
      `the inserted simulation has no baseline_holdings array (got ${typeof row.baseline_holdings}). `
      + `Keys present: ${Object.keys(row).join(', ')}`,
    )
  }
  if (typeof row.baseline_total_value !== 'number') {
    throw new Error(
      `the inserted simulation has no numeric baseline_total_value (got ${typeof row.baseline_total_value})`,
    )
  }
  return {
    baseline_holdings: row.baseline_holdings as InsertedBaselineRow[],
    baseline_total_value: row.baseline_total_value,
  }
}

vi.mock('../../../lib/market-data/latest-closes', () => ({
  fetchLatestClosesForAssets: async () =>
    new Map(
      [...state.closes].map(([symbol, v]) => [
        symbol,
        { close: v.close, date: v.date, symbol },
      ]),
    ),
}))
vi.mock('../../../lib/market-data/unapplied-events', () => ({
  // The export name matters. Mocking the wrong one does not degrade quietly:
  // vitest throws on the missing property, and because the reference is read
  // while BUILDING the Promise.allSettled array it escapes that very
  // allSettled, so fetchBookMarks fails outright instead of falling back.
  fetchUnappliedEvents: async () => ({
    symbols: new Set<string>(),
    bySymbol: new Map(),
    ok: true,
  }),
}))

vi.mock('../../../lib/supabase', () => {
  const builder = (table: string) => {
    const chain: Record<string, unknown> & { insert?: unknown } = {
      select: () => chain,
      eq: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      single: async () => ({ data: { id: 'sim-new' }, error: null }),
      then: (resolve: (v: unknown) => unknown) => resolve(result()),
    }
    const result = () => {
      if (table === 'portfolio_holdings') return { data: state.holdings, error: null }
      if (table === 'trade_queue_items') {
        return {
          data: [{ id: 'tq-1', portfolio_id: PORTFOLIO, asset_id: 'a-nflx', action: 'buy',
                   proposed_shares: 10, proposed_weight: 1, target_price: 60,
                   assets: { id: 'a-nflx', symbol: 'NFLX', company_name: 'Netflix', sector: 'Comm' },
                   portfolios: { id: PORTFOLIO, name: 'Book', portfolio_id: 'B1' } }],
          error: null,
        }
      }
      if (table === 'portfolios') {
        return { data: [{ id: PORTFOLIO, name: 'Book', portfolio_id: 'B1' }], error: null }
      }
      return { data: [], error: null }
    }
    chain.insert = (payload: Record<string, unknown>) => {
      if (table === 'simulations') state.inserted = payload
      return {
        select: () => ({ single: async () => ({ data: { id: 'sim-new' }, error: null }) }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null }),
      }
    }
    return chain
  }
  return { supabase: { from: (t: string) => builder(t) } }
})

vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))

import { CreateSimulationModal } from '../CreateSimulationModal'

function holdingRow(assetId: string, symbol: string, shares: number, price: number) {
  return {
    id: `h-${symbol}`,
    portfolio_id: PORTFOLIO,
    asset_id: assetId,
    shares,
    price,
    date: '2026-12-11',
    assets: { id: assetId, symbol, current_symbol: symbol, company_name: symbol, sector: 'Tech' },
  }
}

async function submitSimulation() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <CreateSimulationModal isOpen onClose={() => {}} selectedTradeIds={['tq-1']} onSuccess={() => {}} />
    </QueryClientProvider>,
  )
  const nameField = await screen.findByPlaceholderText(/e\.g\.,/i)
  fireEvent.change(nameField, { target: { value: 'Baseline check' } })
  // Wait for the holdings AND the derived baseline to arrive. Submitting
  // before they do produced an EMPTY baseline, on which two of these tests
  // passed vacuously -- a zero total is trivially "not the cost total", and
  // an empty holdings array trivially satisfies a per-row coherence check.
  await screen.findByText('Current Portfolio')
  await waitFor(() => {
    const total = screen.getByText('Total Value').previousSibling as HTMLElement | null
    expect(total?.textContent).not.toBe('$0')
  })
  const submit = screen.getByRole('button', { name: /create simulation/i })
  await waitFor(() => expect(submit).not.toBeDisabled())
  fireEvent.click(submit)
}

describe('the simulation baseline a PM sizes against', () => {
  beforeEach(() => {
    state.inserted = null
    state.closes = new Map([
      ['NFLX', { close: NFLX_CLOSE, date: '2026-12-18' }],
      ['AAPL', { close: AAPL_CLOSE, date: '2026-12-18' }],
    ])
    state.holdings = [
      holdingRow('a-nflx', 'NFLX', NFLX_SHARES, NFLX_CARRYING),
      holdingRow('a-aapl', 'AAPL', AAPL_SHARES, AAPL_CARRYING),
    ]
  })

  it('is valued at the market close, not the carrying price', async () => {
    await submitSimulation()
    await waitFor(() => expect(state.inserted).not.toBeNull())

    expect(captured().baseline_total_value).toBeCloseTo(MKT_TOTAL, 2)
    // The defect's number, named so a regression cannot pass quietly.
    expect(captured().baseline_total_value).not.toBeCloseTo(COST_TOTAL, 2)
  })

  it('persists the resolved mark as the row price, not the cost', async () => {
    await submitSimulation()
    await waitFor(() => expect(state.inserted).not.toBeNull())

    const nflx = captured().baseline_holdings.find(h => h.symbol === 'NFLX')!
    expect(nflx.price).toBeCloseTo(NFLX_CLOSE, 4)
    expect(nflx.price).not.toBeCloseTo(NFLX_CARRYING, 2)
  })

  it('computes each weight from the same money as its value', async () => {
    await submitSimulation()
    await waitFor(() => expect(state.inserted).not.toBeNull())

    for (const h of captured().baseline_holdings) {
      // The record must be internally coherent: price x shares = value, and
      // weight = value / total. Mixing a market value beside a carrying
      // weight is what made the old record self-contradictory.
      expect(h.value).toBeCloseTo(h.price * h.shares, 2)
      expect(h.weight).toBeCloseTo((h.value / captured().baseline_total_value) * 100, 6)
    }
  })

  it('gives NFLX its market weight, which is 15 points from its cost weight', async () => {
    await submitSimulation()
    await waitFor(() => expect(state.inserted).not.toBeNull())

    const nflx = captured().baseline_holdings.find(h => h.symbol === 'NFLX')!
    expect(nflx.weight).toBeCloseTo((NFLX_MKT / MKT_TOTAL) * 100, 4)
    expect(nflx.weight).not.toBeCloseTo((NFLX_COST / COST_TOTAL) * 100, 1)
  })

  it('refuses to persist a baseline it cannot fully price', async () => {
    // AAPL has no close. Valuing it at zero and renormalising the rest would
    // hand the desk a confident 100% NFLX book.
    state.closes = new Map([['NFLX', { close: NFLX_CLOSE, date: '2026-12-18' }]])

    await submitSimulation()
    // Nothing is written, and the position is NAMED rather than dropped. The
    // assertion is on the alert, not on a bare /AAPL/ text match: the symbol
    // also appears in the holdings list, so a text query matches several
    // elements and throws for a reason that has nothing to do with the
    // refusal.
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/no current market price for .*AAPL/)
    expect(alert.textContent).toMatch(/every weight in it would be wrong/)
    expect(state.inserted).toBeNull()
  })

  it('does not value an unpriceable position at the carrying price either', async () => {
    state.closes = new Map([['NFLX', { close: NFLX_CLOSE, date: '2026-12-18' }]])
    await submitSimulation()
    // The refusal path must not quietly fall back to cost for the one line.
    expect(state.inserted).toBeNull()
  })
})
