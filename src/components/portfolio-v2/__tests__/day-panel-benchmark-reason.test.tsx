/**
 * "No benchmark on file" and "we could not price the benchmark" are different
 * sentences, and the panel used to print the second for both.
 *
 * ── The defect, observed in the running application ──────────────────────
 *
 * Both Tesseract Demo books hold ZERO rows in `portfolio_benchmark_weights`
 * (verified read-only against production). The Portfolio lens rendered:
 *
 *     Benchmark · 0% priced
 *
 * while the active-weight strip two inches away correctly said "No benchmark
 * on file". One emptiness, two explanations, and the prominent one claimed a
 * market-data failure that was not happening -- on the surface a CIO reads.
 *
 * The cause was at the source, not in the copy: `useDayPerformance` computed
 *
 *     const coverage = benchTotal > 0 ? priced / benchTotal : 0
 *
 * so an absent index was indistinguishable from a wholly unpriced one. This is
 * the project's documented generic-status-mapping class -- a card deriving a
 * metric from a single field and mis-mapping the absent case -- and the fix is
 * at the source: `coverage` is now `number | null`.
 *
 * These assertions are about the RENDERED words, because the words were the
 * defect. `DayPerformance` is a plain prop, so no query is mocked.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import React from 'react'
import { DayPanel } from '../DayPanel'
import type { DayPerformance } from '../../../hooks/useDayPerformance'

// One clock reading. Two would be a race.
const NOW = Date.now()
const asOfDaysAgo = (n: number) =>
  new Date(NOW - n * 86_400_000).toISOString().slice(0, 10)

const day = (over: Partial<DayPerformance> = {}): DayPerformance => ({
  asOf: asOfDaysAgo(1),
  portfolioPct: -1.36,
  benchmarkPct: null,
  coverage: null,
  movers: [
    { assetId: 'a-now', symbol: 'NOW', companyName: 'ServiceNow, Inc.', retPct: -0.1, contribPct: -0.004, weightPct: 7 },
  ],
  lagDays: 1,
  stale: false,
  ...over,
})

const reason = () =>
  screen.getByTestId('bench-unpriced').querySelector('[data-bench-reason]')

describe('why the benchmark figure is missing', () => {
  it('says the index is not on file when there is no index weight at all', () => {
    // coverage null is what the hook now returns for benchTotal === 0.
    render(<DayPanel day={day({ coverage: null })} onOpen={vi.fn()} />)

    expect(screen.getByTestId('bench-unpriced')).toBeInTheDocument()
    expect(reason()).toHaveAttribute('data-bench-reason', 'none-on-file')
    expect(screen.getByText(/Benchmark · none on file/i)).toBeInTheDocument()

    // The exact wrong sentence must not appear. This is the regression.
    expect(screen.queryByText(/0% priced/)).not.toBeInTheDocument()
    expect(screen.queryByText(/% priced/)).not.toBeInTheDocument()
  })

  it('still reports partial pricing when an index DOES exist', () => {
    // A real benchmark, 40% of whose weight could be priced. Below the
    // coverage floor, so no figure -- but the reason is pricing, not absence,
    // and the panel must keep saying so.
    render(<DayPanel day={day({ coverage: 0.4 })} onOpen={vi.fn()} />)

    expect(reason()).toHaveAttribute('data-bench-reason', 'partly-priced')
    expect(screen.getByText(/Benchmark · 40% priced/i)).toBeInTheDocument()
    expect(screen.queryByText(/none on file/i)).not.toBeInTheDocument()
  })

  it('distinguishes zero coverage from no index, which is the whole point', () => {
    // An index exists and NOTHING in it could be priced. This is the one case
    // "0% priced" is the truth, and it must survive the fix -- otherwise the
    // change would have swapped one wrong label for another.
    render(<DayPanel day={day({ coverage: 0 })} onOpen={vi.fn()} />)

    expect(reason()).toHaveAttribute('data-bench-reason', 'partly-priced')
    expect(screen.getByText(/Benchmark · 0% priced/i)).toBeInTheDocument()
    expect(screen.queryByText(/none on file/i)).not.toBeInTheDocument()
  })

  it('shows the benchmark figure itself once enough of the index is priced', () => {
    render(<DayPanel day={day({ coverage: 0.95, benchmarkPct: -0.82 })} onOpen={vi.fn()} />)

    // The fallback slot is gone entirely; there is a real figure instead.
    expect(screen.queryByTestId('bench-unpriced')).not.toBeInTheDocument()
    expect(screen.getByText('-0.82%')).toBeInTheDocument()
  })

  it('never reports the book itself as unpriced because the index is missing', () => {
    // The book's own day does not depend on the index. A missing benchmark
    // must not suppress or qualify the fund's own return.
    render(<DayPanel day={day({ coverage: null, portfolioPct: -1.36 })} onOpen={vi.fn()} />)
    expect(screen.getByText('-1.36%')).toBeInTheDocument()
  })
})
