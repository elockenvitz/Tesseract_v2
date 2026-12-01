/**
 * One deterministic book, used by the whole-lifecycle acceptance test.
 *
 * ── Why a shared fixture and not per-test literals ───────────────────────
 *
 * The thing under test is CONSISTENCY ACROSS LAYERS. A price resolved for the
 * asset header, the number multiplied into a portfolio total, the divisor that
 * turns a target weight into shares, and the figure an outcome is measured
 * against must all be the same number. Per-test literals cannot show that:
 * each layer would be handed its own copy, which is precisely the defect --
 * four stores, three numbers, one instrument, nothing able to notice.
 *
 * So every step of the sequence reads from THIS object, and the test asserts
 * that what each layer produces agrees.
 *
 * ── What is deliberately in here ─────────────────────────────────────────
 *
 * MSFT, AAPL and NVDA, because they are the names in the investment stories
 * the commercial capture depends on, and because NVDA is the instrument that
 * showed four prices on one screen.
 *
 *   MSFT   fresh close, carrying value 186 days old   the ordinary case
 *   AAPL   fresh close, carrying value far from market the measured defect:
 *          a September mark of 228.50 sizing an October approval while the
 *          instrument closed at 332.89
 *   NVDA   fresh close, carrying value equal to MSFT's the four-price case
 *   AVB    close 99 days old                          the severe tier,
 *          measured: AVB's newest close really is 99 days old in production
 *   SQ     no close at all                            unpriceable. A STALE
 *          TICKER, not a provider failure -- the live symbol is XYZ
 *   CASH_USD                                          a balance, not a quote
 *
 * Two portfolios, because an asset carries different weights in different
 * books and a weight computed from the wrong book is a silent error.
 *
 * Two snapshot dates per book, because `portfolio_holdings` is a DATED table
 * whose UNIQUE is (portfolio_id, asset_id, date): summing raw rows counts
 * every past upload as a live position and reports a book uploaded twice at
 * double its NAV. The older rows exist here so that bug cannot pass.
 *
 * ── All dates derive from ONE clock reading ──────────────────────────────
 *
 * A date literal in a fixture is a time bomb, and one has already blocked a
 * production deploy here overnight. `NOW` is fixed so the test is
 * deterministic, and every date is computed from it.
 */

import type { HoldingRow } from '../../portfolio/holdings'
import type { CachedClose } from '../../outcomes/current-price'

/** A Tuesday, 16:00 UTC -- after a US close, on a regular trading day. */
export const NOW = Date.UTC(2026, 11, 1, 16, 0, 0)

const DAY = 86_400_000
export const ymd = (daysAgo: number) =>
  new Date(NOW - daysAgo * DAY).toISOString().slice(0, 10)

export const GROWTH = 'pf-large-cap-growth'
export const VISION = 'pf-vision-5k'

/** Days since each line was marked. The median production mark is 186 days. */
const MARKED = 186

export const ASSETS = {
  MSFT: 'a-msft',
  AAPL: 'a-aapl',
  NVDA: 'a-nvda',
  AVB: 'a-avb',
  SQ: 'a-sq',
  CASH: 'a-cash-usd',
} as const

interface Line {
  assetId: string
  symbol: string
  shares: number
  /** The carrying value -- `portfolio_holdings.price`. */
  mark: number | null
  /** Per-share average cost. */
  cost: number | null
  sector: string
}

/**
 * Large Cap Growth. The book the commercial narrative follows.
 *
 * Known quantities, chosen so every derived figure is a round enough number
 * to check by hand in a review.
 */
const GROWTH_LINES: Line[] = [
  { assetId: ASSETS.MSFT, symbol: 'MSFT', shares: 100, mark: 385.2, cost: 310.0, sector: 'Technology' },
  // The measured defect: marked at 228.50 since September while the real
  // close is 332.89. Sizing off this mark bought 743 shares where the same
  // instruction at the close is ~510.
  { assetId: ASSETS.AAPL, symbol: 'AAPL', shares: 200, mark: 228.5, cost: 150.0, sector: 'Technology' },
  { assetId: ASSETS.NVDA, symbol: 'NVDA', shares: 50, mark: 385.2, cost: 120.0, sector: 'Technology' },
  { assetId: ASSETS.AVB, symbol: 'AVB', shares: 80, mark: 180.25, cost: 175.0, sector: 'Real Estate' },
  // No close exists for this symbol. Nothing can say what it is worth.
  { assetId: ASSETS.SQ, symbol: 'SQ', shares: 400, mark: null, cost: 60.0, sector: 'Financials' },
  { assetId: ASSETS.CASH, symbol: 'CASH_USD', shares: 50_000, mark: 1, cost: 1, sector: 'Cash' },
]

/** Vision Fund 5K. Holds AAPL too, at a very different weight. */
const VISION_LINES: Line[] = [
  { assetId: ASSETS.AAPL, symbol: 'AAPL', shares: 10, mark: 228.5, cost: 200.0, sector: 'Technology' },
  { assetId: ASSETS.MSFT, symbol: 'MSFT', shares: 500, mark: 385.2, cost: 400.0, sector: 'Technology' },
  { assetId: ASSETS.CASH, symbol: 'CASH_USD', shares: 10_000, mark: 1, cost: 1, sector: 'Cash' },
]

function rowsFor(portfolioId: string, lines: Line[], daysAgo: number, sharesScale = 1): HoldingRow[] {
  return lines.map(l => ({
    portfolio_id: portfolioId,
    asset_id: l.assetId,
    shares: l.shares * sharesScale,
    price: l.mark,
    cost: l.cost,
    date: ymd(daysAgo),
    assets: {
      id: l.assetId,
      symbol: l.symbol,
      company_name: l.symbol,
      sector: l.sector,
      industry: l.sector,
    },
  }))
}

/**
 * Every holdings row, newest first, both books, two snapshots each.
 *
 * The SUPERSEDED snapshot carries HALF the shares. That is the trap: if any
 * layer sums raw rows instead of reducing to the newest row per
 * (portfolio, asset), the book reports 1.5x its real size -- and the error is
 * plausible-looking rather than absurd, which is why it survived.
 */
export const HOLDING_ROWS: HoldingRow[] = [
  ...rowsFor(GROWTH, GROWTH_LINES, MARKED),
  ...rowsFor(VISION, VISION_LINES, MARKED),
  ...rowsFor(GROWTH, GROWTH_LINES, MARKED + 120, 0.5),
  ...rowsFor(VISION, VISION_LINES, MARKED + 120, 0.5),
]

/**
 * The canonical stored closes, as `price_history_cache` holds them.
 *
 * AVB's is 99 days old, which is the real production figure. SQ is absent --
 * an absent key means "we do not know this price", which a caller must
 * handle rather than paper over.
 */
export const CLOSES = new Map<string, CachedClose>([
  ['MSFT', { close: 497.12, date: ymd(1) }],
  ['AAPL', { close: 332.89, date: ymd(1) }],
  ['NVDA', { close: 492.57, date: ymd(1) }],
  ['AVB', { close: 180.25, date: ymd(99) }],
])

/** No closes at all -- the provider outage / cold-cache case. */
export const NO_CLOSES = new Map<string, CachedClose>()

/**
 * Analyst-authored price targets. NOT market prices.
 *
 * A target is a judgment with an author and a date. It must never be resolved
 * as a price, and a market move must never silently edit one.
 */
export const TARGETS: Record<string, { target: number; authoredDaysAgo: number }> = {
  [ASSETS.MSFT]: { target: 560.0, authoredDaysAgo: 30 },
  [ASSETS.AAPL]: { target: 300.0, authoredDaysAgo: 45 },
  [ASSETS.NVDA]: { target: 450.0, authoredDaysAgo: 20 },
}

/**
 * The historical close on the day a decision was made.
 *
 * Step 14 measures an outcome against THIS, never against today's price.
 * Substituting the current price is look-ahead bias, and it is how a decision
 * gets credit for information it did not have.
 */
export const DECISION_DAY = {
  assetId: ASSETS.NVDA,
  decidedDaysAgo: 120,
  closeOnDecisionDay: 410.0,
  /** What was actually paid. Immutable evidence, never re-resolved. */
  executedPrice: 412.35,
  executedShares: 50,
}
