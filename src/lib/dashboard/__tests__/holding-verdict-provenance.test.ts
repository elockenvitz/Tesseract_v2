/**
 * A verdict about someone's position must not be computed from a stale mark.
 *
 * ── The defect ───────────────────────────────────────────────────────────
 *
 * `classifyHolding` read `portfolio_holdings.price` -- a carrying value,
 * median age 186 days on production, 1,098 of 1,204 positions marked over 30
 * days ago -- computed `returnPct` from it, and from that assigned a status:
 *
 *     if (deepLoss)  status = 'at-risk',   `${returnPct}% drawdown`
 *     if (strong)    status = 'opportunity', `+${returnPct}% -- consider adding`
 *
 * Displaying a stale number is one kind of wrong. Putting a "-23% drawdown"
 * badge on an analyst's position, derived from a mark nobody refreshed since
 * June, is a different kind: it is a false statement about that person's work,
 * rendered with the confidence of a measurement. It is the same arithmetic
 * that reported an MSFT trade executed at 501.11 against a 497.12 close as
 * -23.1% and -$19K.
 *
 * ── What is asserted here ────────────────────────────────────────────────
 *
 * The fix has two halves, and the tests are weighted toward the second
 * because it is the one that is easy to get wrong:
 *
 *   1. With canonical closes supplied, the figures come from the market.
 *   2. WITHOUT them -- or with a price too old to be evidence -- the
 *      return-derived verdict is WITHHELD, while everything that does not
 *      depend on the price keeps working. A high-impact pending decision is
 *      still surfaced. Thesis-age staleness is still surfaced. Those are
 *      facts about the workflow and the document, not about the price, and
 *      suppressing them would hide real work.
 *
 * Over-suppression would be its own bug, so it gets as many tests as
 * under-suppression.
 */
import { describe, it, expect } from 'vitest'
import { classifyAllHoldings, classifyHolding, type ClassifiedHolding } from '../portfolioIntelligence'
import type { CachedClose } from '../../outcomes/current-price'
import type { DashboardItem } from '../../../types/dashboard-item'

const DAY = 86_400_000
// One clock reading for the whole file.
const NOW = Date.UTC(2026, 11, 1, 16, 0, 0)
const ymd = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString().slice(0, 10)
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString()

const BOOK = 'pf-1'

function holding(opts: {
  assetId: string
  symbol: string
  shares: number
  /** The carrying value. */
  mark: number | null
  cost: number
  markedDaysAgo?: number
  thesisAgeDays?: number
}) {
  return {
    portfolio_id: BOOK,
    asset_id: opts.assetId,
    shares: opts.shares,
    price: opts.mark,
    cost: opts.cost,
    date: ymd(opts.markedDaysAgo ?? 186),
    assets: {
      id: opts.assetId,
      symbol: opts.symbol,
      company_name: opts.symbol,
      sector: 'Technology',
      industry: 'Software',
      updated_at: iso(opts.thesisAgeDays ?? 10),
    },
  }
}

const closes = (entries: Record<string, CachedClose>) => ({
  closes: new Map(Object.entries(entries)),
  now: NOW,
})

const byId = (rows: ClassifiedHolding[], id: string) => rows.find(r => r.assetId === id)!

/**
 * A position marked at 500 and costing 310 that has actually FALLEN to 240.
 *
 * The carrying value says +61%. The market says -23%. Both verdicts are
 * available from the same row depending on which number you believe, which is
 * exactly why provenance has to gate the judgment.
 */
const FALLEN = holding({ assetId: 'a-fall', symbol: 'FALL', shares: 100, mark: 500, cost: 310 })

describe('with canonical closes, the figures and the verdict come from the market', () => {
  const rows = classifyAllHoldings(
    [FALLEN],
    [],
    closes({ FALL: { close: 240, date: ymd(1) } }),
  )
  const h = byId(rows, 'a-fall')

  it('prices from the close, not the carrying value', () => {
    expect(h.price).toBe(240)
    expect(h.marketValue).toBeCloseTo(24_000, 2)
    expect(h.priceOrigin).toBe('stored_close')
    expect(h.priceFreshness).toBe('fresh')
  })

  it('states the drawdown verdict, because the price supports one', () => {
    // 100 * (240 - 310) = -7,000 on a 31,000 basis = -22.6%.
    expect(h.returnPct).toBeCloseTo((-7_000 / 31_000) * 100, 4)
    expect(h.verdictWithheld).toBe(false)
    expect(h.status).toBe('at-risk')
    expect(h.statusReason).toMatch(/drawdown/)
  })

  it('would have reported a GAIN from the carrying value', () => {
    // The same row, no closes: 500 vs 310 cost reads +61%, and the old code
    // would have called it an opportunity.
    const stale = byId(classifyAllHoldings([FALLEN], []), 'a-fall')
    expect(stale.returnPct).toBeGreaterThan(50)
    // Opposite sign from the truth. This is the defect, in one assertion.
    expect(Math.sign(stale.returnPct)).not.toBe(Math.sign(h.returnPct))
  })
})

describe('without a market price, the verdict is withheld', () => {
  it('does not call a carrying-value gain an opportunity', () => {
    const h = byId(classifyAllHoldings([FALLEN], []), 'a-fall')
    expect(h.verdictWithheld).toBe(true)
    expect(h.status).not.toBe('opportunity')
    expect(h.status).not.toBe('at-risk')
  })

  it('says why, instead of saying "On track"', () => {
    const h = byId(classifyAllHoldings([FALLEN], []), 'a-fall')
    // "On track" is itself a claim, and it is the reassuring reading of no
    // information.
    expect(h.statusReason).not.toBe('On track')
    expect(h.statusReason).toMatch(/not assessed|cannot assess/i)
  })

  it('withholds on a severely stale close too, not just on a missing one', () => {
    const rows = classifyAllHoldings(
      [FALLEN],
      [],
      closes({ FALL: { close: 240, date: ymd(99) } }),
    )
    const h = byId(rows, 'a-fall')
    // A 99-day close is the real AVB case in production. It is dated, so it
    // prices the line -- but it is not evidence for a judgment.
    expect(h.priceFreshness).toBe('severely_stale')
    expect(h.price).toBe(240)
    expect(h.verdictWithheld).toBe(true)
    expect(h.status).not.toBe('at-risk')
  })

  it('does NOT withhold on a merely stale close', () => {
    // 8 days: past the 5-day daily-close policy, nowhere near severe. The
    // verdict stands, because the price is still evidence.
    const rows = classifyAllHoldings(
      [FALLEN],
      [],
      closes({ FALL: { close: 240, date: ymd(8) } }),
    )
    const h = byId(rows, 'a-fall')
    expect(h.priceFreshness).toBe('stale')
    expect(h.verdictWithheld).toBe(false)
    expect(h.status).toBe('at-risk')
  })

  it('reports an unpriceable line as unpriced, not as worthless', () => {
    const noMark = holding({ assetId: 'a-none', symbol: 'ZZZZ', shares: 400, mark: null, cost: 60 })
    const h = byId(classifyAllHoldings([noMark], [], closes({})), 'a-none')

    expect(h.priced).toBe(false)
    expect(h.marketValue).toBe(0)
    expect(h.shares).toBe(400)
    expect(h.statusReason).toMatch(/no price/i)
  })
})

describe('withholding does not suppress what the price has nothing to do with', () => {
  it('still surfaces a high-impact pending decision', () => {
    const item = {
      id: 'd-1',
      severity: 'HIGH',
      asset: { id: 'a-fall' },
    } as unknown as DashboardItem

    const h = byId(classifyAllHoldings([FALLEN], [item]), 'a-fall')
    // No market price, so no return verdict -- but a pending high-impact
    // decision is a fact about the workflow and must still be shown.
    expect(h.verdictWithheld).toBe(true)
    expect(h.status).toBe('at-risk')
    expect(h.statusReason).toBe('High-impact decision pending')
  })

  it('still surfaces an aging thesis', () => {
    const old = holding({
      assetId: 'a-old', symbol: 'OLD', shares: 10, mark: 100, cost: 100,
      thesisAgeDays: 200,
    })
    // `{ now: NOW }` with NO closes: the unmarked PRICE path, but a pinned
    // clock. Without it the classifier falls back to the real `Date.now()`,
    // and a 200-day thesis reads 199 -- a test failing for the wrong reason.
    const h = byId(classifyAllHoldings([old], [], { now: NOW }), 'a-old')

    // A thesis's age is a fact about a document's date. It owes nothing to
    // the price, so it survives the withholding.
    expect(h.verdictWithheld).toBe(true)
    expect(h.status).toBe('stale')
    expect(h.statusReason).toMatch(/Thesis 200d/)
  })

  it('leaves cash alone entirely', () => {
    const cash = holding({ assetId: 'a-cash', symbol: 'CASH_USD', shares: 25_000, mark: 1, cost: 1 })
    const h = byId(classifyAllHoldings([cash], [], closes({})), 'a-cash')

    // Cash has no return to judge and never carried a verdict. Withholding on
    // it would be meaningless, and marking it unpriced would report an
    // all-cash book as unvalued.
    expect(h.verdictWithheld).toBe(false)
    expect(h.priced).toBe(true)
    expect(h.marketValue).toBeCloseTo(25_000, 2)
  })
})

describe('omitting the marks changes no figure', () => {
  /**
   * The compatibility half. A caller not yet wired must see the same numbers
   * it saw before, so that wiring each one stays a separate decision.
   */
  const rows = [
    holding({ assetId: 'a-1', symbol: 'AAA', shares: 100, mark: 50, cost: 40 }),
    holding({ assetId: 'a-2', symbol: 'BBB', shares: 200, mark: 25, cost: 30 }),
  ]

  it('values and weights exactly as before', () => {
    const out = classifyAllHoldings(rows, [])
    // 100*50 + 200*25 = 10,000
    expect(out.reduce((s, h) => s + h.marketValue, 0)).toBeCloseTo(10_000, 2)
    expect(byId(out, 'a-1').marketValue).toBeCloseTo(5_000, 2)
    expect(byId(out, 'a-1').weight).toBeCloseTo(50, 6)
    expect(byId(out, 'a-2').weight).toBeCloseTo(50, 6)
  })

  it('agrees with the marked path when the closes equal the marks', () => {
    // The seam test: if `buildBook` and the legacy arithmetic disagreed, this
    // is where it would show, because both are computing the same book.
    const unmarked = classifyAllHoldings(rows, [])
    const marked = classifyAllHoldings(
      rows, [],
      closes({ AAA: { close: 50, date: ymd(1) }, BBB: { close: 25, date: ymd(1) } }),
    )

    expect(marked.reduce((s, h) => s + h.marketValue, 0)).toBeCloseTo(
      unmarked.reduce((s, h) => s + h.marketValue, 0), 2,
    )
    expect(byId(marked, 'a-1').weight).toBeCloseTo(byId(unmarked, 'a-1').weight, 6)
  })
})

describe('classifyHolding alone is unchanged without a mark', () => {
  it('keeps its previous signature and behaviour', () => {
    // Called the old way, with four arguments. Any caller outside this module
    // that has not been updated must keep working.
    const h = classifyHolding(FALLEN, 50_000, [], new Date(NOW))
    expect(h.price).toBe(500)
    expect(h.marketValue).toBeCloseTo(50_000, 2)
    expect(h.weight).toBeCloseTo(100, 6)
    // And the verdict is withheld, because an undated carrying value cannot
    // support one. That IS the behaviour change, and it is the only one.
    expect(h.verdictWithheld).toBe(true)
  })
})
