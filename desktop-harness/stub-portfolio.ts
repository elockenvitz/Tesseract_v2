/**
 * The Portfolio lens, with a book behind it.
 *
 * Without this the harness resolved no portfolio and the lens rendered a blank
 * page -- exactly the trap `stub-research` was written to close, and exactly
 * why two rounds of "apply this to the other lenses" shipped changes to
 * Portfolio that nobody had looked at.
 *
 * The book is built from the SAME fixtures the Ideas field uses, so a name
 * carries one price, one weight and one framework wherever it appears. A
 * harness whose lenses disagree about NVDA is worse than no harness.
 */
import { useEffect, useState } from 'react'
import { buildBook } from '../src/lib/portfolio/holdings'
import type { Book, Position, HoldingRow, BookMarks } from '../src/lib/portfolio/holdings'
import type { PositionFrame } from '../src/lib/desktop-portfolio/model'
import { FRAMEWORK, EXPOSURE } from './fixtures'

interface Row {
  assetId: string; symbol: string; name: string; sector: string
  weightPct: number; price: number; days: number | null
  evidence: number; newEvidence: number; ladder: boolean
}

/*
 * Twenty-two lines, because the shape of a book is part of what the lens is
 * for. Six names would make every distribution look flat and every "against
 * the whole book" comparison meaningless.
 */
const ROWS: Row[] = [
  { assetId: 'a-nvda', symbol: 'NVDA', name: 'NVIDIA Corp', sector: 'Information Technology', weightPct: 7.4, price: 141.8, days: 214, evidence: 2, newEvidence: 0, ladder: false },
  { assetId: 'a-msft', symbol: 'MSFT', name: 'Microsoft Corp', sector: 'Information Technology', weightPct: 5.8, price: 448.2, days: 12, evidence: 6, newEvidence: 1, ladder: false },
  { assetId: 'a-lly', symbol: 'LLY', name: 'Eli Lilly & Co', sector: 'Health Care', weightPct: 4.9, price: 932.4, days: 38, evidence: 5, newEvidence: 0, ladder: true },
  { assetId: 'a-aapl', symbol: 'AAPL', name: 'Apple Inc', sector: 'Information Technology', weightPct: 3.1, price: 226.9, days: 152, evidence: 4, newEvidence: 2, ladder: false },
  { assetId: 'a-tsm', symbol: 'TSM', name: 'Taiwan Semiconductor', sector: 'Information Technology', weightPct: 2.8, price: 189.4, days: 21, evidence: 4, newEvidence: 0, ladder: false },
  { assetId: 'a-pfe', symbol: 'PFE', name: 'Pfizer Inc', sector: 'Health Care', weightPct: 2.1, price: 24.1, days: 140, evidence: 3, newEvidence: 1, ladder: false },
  { assetId: 'a-xom', symbol: 'XOM', name: 'Exxon Mobil', sector: 'Energy', weightPct: 1.9, price: 118.2, days: 168, evidence: 2, newEvidence: 0, ladder: false },
  { assetId: 'a-jpm', symbol: 'JPM', name: 'JPMorgan Chase', sector: 'Financials', weightPct: 1.7, price: 214.6, days: 44, evidence: 3, newEvidence: 0, ladder: false },
  { assetId: 'a-baba', symbol: 'BABA', name: 'Alibaba Group', sector: 'Consumer Discretionary', weightPct: 1.6, price: 84.3, days: null, evidence: 1, newEvidence: 0, ladder: false },
  { assetId: 'a-dash', symbol: 'DASH', name: 'DoorDash Inc', sector: 'Consumer Discretionary', weightPct: 1.4, price: 212.8, days: 64, evidence: 6, newEvidence: 2, ladder: true },
  { assetId: 'a-ko', symbol: 'KO', name: 'Coca-Cola Co', sector: 'Consumer Staples', weightPct: 1.3, price: 71.2, days: 212, evidence: 2, newEvidence: 0, ladder: false },
  { assetId: 'a-unh', symbol: 'UNH', name: 'UnitedHealth Group', sector: 'Health Care', weightPct: 1.2, price: 512.4, days: 71, evidence: 3, newEvidence: 0, ladder: false },
  { assetId: 'a-cat', symbol: 'CAT', name: 'Caterpillar Inc', sector: 'Industrials', weightPct: 1.1, price: 348.9, days: 96, evidence: 2, newEvidence: 1, ladder: false },
  { assetId: 'a-nee', symbol: 'NEE', name: 'NextEra Energy', sector: 'Utilities', weightPct: 0.9, price: 78.5, days: 133, evidence: 1, newEvidence: 0, ladder: false },
  { assetId: 'a-lin', symbol: 'LIN', name: 'Linde plc', sector: 'Materials', weightPct: 0.8, price: 462.1, days: 58, evidence: 2, newEvidence: 0, ladder: false },
  { assetId: 'a-amt', symbol: 'AMT', name: 'American Tower', sector: 'Real Estate', weightPct: 0.7, price: 198.3, days: 187, evidence: 1, newEvidence: 0, ladder: false },
  { assetId: 'a-vz', symbol: 'VZ', name: 'Verizon', sector: 'Communication Services', weightPct: 0.6, price: 41.7, days: 204, evidence: 1, newEvidence: 0, ladder: false },
  { assetId: 'a-cost', symbol: 'COST', name: 'Costco Wholesale', sector: 'Consumer Staples', weightPct: 0.6, price: 894.2, days: 33, evidence: 2, newEvidence: 0, ladder: false },
  { assetId: 'a-adbe', symbol: 'ADBE', name: 'Adobe Inc', sector: 'Information Technology', weightPct: 0.5, price: 512.8, days: 119, evidence: 1, newEvidence: 0, ladder: false },
  { assetId: 'a-nke', symbol: 'NKE', name: 'Nike Inc', sector: 'Consumer Discretionary', weightPct: 0.4, price: 72.4, days: 241, evidence: 1, newEvidence: 0, ladder: false },
  { assetId: 'a-mrk', symbol: 'MRK', name: 'Merck & Co', sector: 'Health Care', weightPct: 0.3, price: 108.9, days: 88, evidence: 1, newEvidence: 0, ladder: false },
  { assetId: 'a-tel', symbol: 'TEL', name: 'TE Connectivity', sector: 'Information Technology', weightPct: 0.2, price: 152.1, days: 266, evidence: 0, newEvidence: 0, ladder: false },
]

const TOTAL = 4_820_000_000
const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString()

/*
 * ── Why the book is BUILT rather than written ─────────────────────────────
 *
 * This used to hand-roll `Position` objects and cast the result
 * `as unknown as Book`. The cast was load-bearing, and it was hiding things:
 *
 *  - Every provenance field F-013 added was ABSENT. `priceOrigin`,
 *    `priceFreshness`, `priceAgeDays`, `priced` and `priceConcern` were
 *    undefined on all 23 lines, which is not a state the real `buildBook`
 *    can produce.
 *  - `Book.valuationComplete` and `unpricedCount` were absent too, and the
 *    incomplete-valuation badge renders on `!book.valuationComplete`. With
 *    that field undefined the badge renders on EVERY book. Measured by
 *    putting the old shape back and reading the DOM: the label loses its
 *    number and reads "positions unpriced, not in this total", and the hover
 *    text reads "undefined of 22 positions could not be priced". So this
 *    harness could not have shown the badge working; it could only ever have
 *    shown it broken, on books that were completely valued.
 *
 * That is the harness measuring itself, which is the trap this directory's
 * own comments keep warning about. The book now comes out of the real
 * `buildBook` over real `HoldingRow`s against real `BookMarks`, so the
 * figures and the provenance on screen are produced by the code the app runs.
 *
 * ── What the fixture deliberately contains ───────────────────────────────
 *
 *   fresh         a close dated yesterday. The normal case.
 *   severely      a close 200 days old, past the 30-day severe-staleness
 *   stale         threshold, so a return-derived verdict is WITHHELD.
 *   unpriceable   no close and no carrying mark. Contributes 0 to the book,
 *                 which is exactly why the badge has to exist: the remaining
 *                 lines still sum to 100% and the book looks complete.
 *
 * BABA and TEL are the unpriceable pair, mirroring the two real production
 * positions in that state (ZOOM and SQ in Small Cap Growth), so the count on
 * screen is 2 for the same reason it is 2 on production.
 */
const SEVERELY_STALE = new Set(['a-nvda'])
const UNPRICEABLE = new Set(['a-baba', 'a-tel'])

const holdingRow = (r: Row) => ({
  portfolio_id: 'p1',
  asset_id: r.assetId,
  shares: Math.round((TOTAL * (r.weightPct / 100)) / r.price),
  // An unpriceable line has no carrying mark either. A row WITH a mark is
  // priceable from `book_mark`, which is a different state entirely.
  price: UNPRICEABLE.has(r.assetId) ? null : r.price,
  cost: +(r.price * 0.86).toFixed(2),
  date: ago(1).slice(0, 10),
  assets: {
    id: r.assetId, symbol: r.symbol, current_symbol: null,
    company_name: r.name, sector: r.sector, industry: null,
  },
})

const cashRow = {
  portfolio_id: 'p1',
  asset_id: 'a-cash',
  shares: TOTAL * 0.575,
  price: 1,
  cost: 1,
  date: ago(1).slice(0, 10),
  assets: {
    id: 'a-cash', symbol: 'CASH_USD', current_symbol: null,
    company_name: 'Cash', sector: null, industry: null,
  },
}

const HOLDING_ROWS = [...ROWS.map(holdingRow), cashRow] as unknown as HoldingRow[]

/** One clock for the whole fixture. A second reading would be a race. */
const FIXTURE_NOW = Date.now()
const closeDate = (d: number) =>
  new Date(FIXTURE_NOW - d * 86_400_000).toISOString().slice(0, 10)

const CLOSES = new Map<string, { close: number; date: string }>()
for (const r of ROWS) {
  if (UNPRICEABLE.has(r.assetId)) continue
  CLOSES.set(r.symbol, {
    close: r.price,
    date: closeDate(SEVERELY_STALE.has(r.assetId) ? 200 : 1),
  })
}

const MARKS: BookMarks = { closes: CLOSES, now: FIXTURE_NOW }

const BOOK: Book = buildBook('p1', HOLDING_ROWS, MARKS)

const FRAMES: Record<string, PositionFrame> = Object.fromEntries(ROWS.map(r => {
  const f = FRAMEWORK[r.assetId] as { ladder?: unknown } | undefined
  return [r.assetId, {
    thesisUpdatedAt: r.days == null ? null : ago(r.days),
    daysSinceReview: r.days,
    newEvidence: r.newEvidence,
    evidenceCount: r.evidence,
    // Only where the fixture genuinely has priced rungs. A ladder invented for
    // the harness would make tiles draw a scale the real lens cannot.
    ladder: r.ladder && f?.ladder
      ? ({
          assetId: r.assetId, symbol: r.symbol, companyName: r.name,
          cases: f.ladder, updatedAt: ago(r.days ?? 30), valid: true, reason: '',
        } as never)
      : null,
    liveIdea: r.symbol === 'LLY'
      ? ({ id: 'i-lly', action: 'buy', stage: 'decision_ready', createdAt: ago(38) } as never)
      : null,
  } satisfies PositionFrame]
}))

/*
 * An index file, so "against the benchmark" has a benchmark.
 *
 * Deliberately NOT the book's own weights with noise on them. A real index
 * disagrees with an active book in specific ways: it holds names the book
 * refuses (the underweights, which are the half a holdings-only view cannot
 * see), it is far smaller in the manager's favourites, and it is roughly
 * equal in the ones nobody has a view on. All three shapes are here, or the
 * strip would draw a flat line and look correct while proving nothing.
 */
const BENCH: Record<string, number> = {
  'a-nvda': 6.1, 'a-msft': 6.4, 'a-lly': 1.4, 'a-aapl': 5.9, 'a-tsm': 0.0,
  'a-pfe': 0.6, 'a-xom': 1.1, 'a-jpm': 1.3, 'a-baba': 0.0, 'a-dash': 0.2,
  'a-ko': 0.6, 'a-unh': 1.0, 'a-cat': 0.3, 'a-nee': 0.3, 'a-lin': 0.4,
  'a-amt': 0.3, 'a-vz': 0.5, 'a-cost': 0.8, 'a-adbe': 0.5, 'a-nke': 0.3,
  'a-mrk': 0.7, 'a-tel': 0.1,
  // Held by the index, not by the book. The underweights.
  'a-goog': 3.9, 'a-amzn': 3.6, 'a-meta': 2.4, 'a-brk': 1.7, 'a-avgo': 1.6,
  'a-tsla': 1.5, 'a-jnj': 0.8, 'a-wmt': 0.7,
}

export const useActiveWeights = (book: Book | null) => {
  /*
   * A state machine, not an array.
   *
   * `useActiveWeights` returns `BenchmarkComparison` -- one of loading,
   * unavailable, none or ready, each carrying `rows`. This stub returned a
   * bare `ActiveWeight[]`, so `PortfolioWorkspace`'s
   * `useDayPerformance(book, benchmark.rows)` was handed `undefined` and the
   * lens threw before it rendered a single row:
   *
   *   TypeError: Cannot read properties of undefined (reading 'length')
   *
   * The distinction matters beyond the crash: an empty `rows` with state
   * `ready` means the book matches the index, and with state `unavailable`
   * means nobody knows. Collapsing both to `[]` is the assumed-zero the
   * benchmark module exists to prevent.
   */
  // The benchmark file lands after the book, and before the prices.
  const ready = useReady(1300)
  if (!book || !ready) return { state: 'loading' as const, rows: [] }
  const held = book.positions.filter(p => !p.isCash)
  const seen = new Set(held.map(p => p.assetId))
  const rows = held.map(p => ({
    assetId: p.assetId, symbol: p.symbol, companyName: p.companyName,
    weightPct: p.weightPct, benchPct: BENCH[p.assetId] ?? 0,
    activePct: p.weightPct - (BENCH[p.assetId] ?? 0),
  }))
  for (const [assetId, w] of Object.entries(BENCH)) {
    if (seen.has(assetId) || w < 0.25) continue
    rows.push({
      assetId, symbol: assetId.replace('a-', '').toUpperCase(), companyName: null,
      weightPct: 0, benchPct: w, activePct: -w,
    })
  }
  return {
    state: 'ready' as const,
    rows: rows.sort((a, b) => Math.abs(b.activePct) - Math.abs(a.activePct)),
  }
}

/*
 * Optional latency, so the load SEQUENCE can be looked at.
 *
 * The stubs were synchronous, which meant the harness only ever showed the
 * settled page -- and three separate attempts at "the portfolio lens is
 * hitchy" were made without once reproducing it. `?slow=1` gives each query
 * its own delay, in the order the real ones resolve, so the intermediate
 * states are visible and measurable.
 */
const slow = new URLSearchParams(location.search).get('slow') === '1'

/**
 * Has this query's latency elapsed?
 *
 * A clock, not a value wrapper. The first version wrapped the value and read
 * it once in an effect keyed on the delay -- so `useBook`, whose value depends
 * on a portfolio id that arrives later, captured `null` and kept it forever.
 * A readiness flag has nothing to go stale.
 */
function useReady(ms: number) {
  const [ready, setReady] = useState(!slow)
  useEffect(() => {
    if (!slow) return
    const t = setTimeout(() => setReady(true), ms)
    return () => clearTimeout(t)
  }, [ms])
  return ready
}

const PORTFOLIOS = ({
  portfolios: [
    { id: 'p1', name: 'Global Equity', role: 'pm', positionCount: ROWS.length },
    { id: 'p2', name: 'Income', role: 'analyst', positionCount: 14 },
  ] as never,
  isLoading: false,
})

export const usePortfolioList = () => {
  const ready = useReady(250)
  return { portfolios: ready ? PORTFOLIOS.portfolios : ([] as never), isLoading: !ready }
}

export const useBook = (portfolioId: string | null) => {
  const ready = useReady(550)
  return {
    book: ready && portfolioId ? BOOK : null,
    isLoading: portfolioId != null && !ready,
  }
}

export const useBookFrames = (_book: Book | null) => {
  const ready = useReady(900)
  return { frames: ready ? FRAMES : {}, pending: !ready }
}

export const usePositionDetail = (p: Position | null) => {
  if (!p) return { detail: undefined, isLoading: false }
  const f = FRAMEWORK[p.assetId] as
    { closes?: unknown; spot?: number; target?: number } | undefined
  const e = EXPOSURE[p.assetId]
  return {
    detail: {
      history: f?.closes ?? [],
      spot: f?.spot ?? p.price,
      target: f?.target ?? null,
      evidenceCount: FRAMES[p.assetId]?.evidenceCount ?? 0,
      sectionCount: 3,
      rank: e?.rank ?? null,
      of: e?.of ?? ROWS.length,
    } as never,
    isLoading: false,
  }
}
