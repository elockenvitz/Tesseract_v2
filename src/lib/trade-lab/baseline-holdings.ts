/**
 * Build a Trade Lab simulation baseline on the canonical price basis.
 *
 * ── Why this module exists ────────────────────────────────────────────────
 *
 * `SimulationPage` built its baseline twice, both times like this:
 *
 *     const totalValue = holdings.reduce((s, h) => s + h.shares * h.price, 0)
 *     weight: (h.shares * h.price) / totalValue * 100
 *
 * `h.price` is the CARRYING mark stored on the holding, not a current market
 * price. So Trade Lab reported a position's weight on the carrying basis
 * while the Portfolio page reported it on the market basis, and the two
 * disagreed on the same position on the same day.
 *
 * Measured on production Concentrated Quality, 2026-12-02:
 *
 *     symbol   Trade Lab Wt%   Portfolio page   basis of the difference
 *     MSFT         14.50%          16.74%       385.20 carrying vs 475.46 close
 *     V            11.50%          14.37%       318.25 carrying vs 424.97 close
 *     BRK.B        10.00%          12.61%       425.80 carrying vs 574.12 close
 *
 * Worse than a disagreement between surfaces: the table MIXED the two bases
 * internally. `Sim $` came from a market `priceMap` while `Wt%` came from the
 * carrying figure above, so MSFT rendered `14.50%` beside `$44,744,114`,
 * which is 94,107 × 475.46 — a market number next to a carrying weight. Any
 * `Δ Wt` and `Δ $` read off that row were computed on different money.
 *
 * And the baseline is PERSISTED into `simulations.baseline_holdings`, so the
 * carrying weights were frozen into the record rather than merely displayed.
 *
 * ── What this does instead ────────────────────────────────────────────────
 *
 * It resolves every mark through `markFor`, the same canonical authority
 * `buildBook` and (since PR #391) `currentBook` and the Explore lens use. One
 * basis, one clock reading, cash at par.
 *
 * A position that cannot be priced is NOT valued at zero and NOT silently
 * dropped. It is returned with `value: 0` and `weight: 0` and counted in
 * `unpriced`, so a caller can say the valuation is incomplete rather than
 * presenting a confident weight derived from a partial denominator. Silently
 * normalising an incomplete book into apparently accurate weights is the
 * failure this repository has hit most often.
 */
import { markFor, type BookMarks, type HoldingRow } from '../portfolio/holdings'
import { isCashLine } from '../signals/instruments'
import type { BaselineHolding } from '../../types/trading'

/** A `portfolio_holdings` row joined to its asset, as the page selects it. */
export interface BaselineSourceRow {
  asset_id: string
  shares: number
  price: number
  date?: string | null
  assets?: {
    id?: string | null
    symbol?: string | null
    current_symbol?: string | null
    company_name?: string | null
    sector?: string | null
  } | null
}

export interface BaselineResult {
  holdings: BaselineHolding[]
  /** Market value of everything that could be priced. The weight denominator. */
  totalValue: number
  /** Symbols with no usable mark. Non-empty means the valuation is partial. */
  unpriced: string[]
  /** Distinct price origins used, so a mixed basis cannot pass unnoticed. */
  originsUsed: string[]
  /**
   * Non-cash symbols that resolved to the CARRYING price.
   *
   * `originsUsed` reports that a `book_mark` was used somewhere; it cannot
   * say whether that was legitimate. Cash is marked at par and `markFor`
   * reports par as `book_mark`, so a book holding CASH_USD always carries a
   * `book_mark` origin and a caller refusing on `originsUsed` alone would
   * refuse every funded book.
   *
   * This names the lines where it is NOT legitimate: a security valued at
   * what it cost because no stored close could be found for it. Non-empty
   * means the baseline silently MIXES bases -- some positions at market,
   * these at cost -- which is worse than being wholly on one basis, because
   * the weights are then computed against a denominator that is part market
   * value and part history.
   *
   * It is deliberately separate from `unpriced`. `unpriced` means there was
   * no usable number at all; this means there was a number and it was the
   * wrong KIND of number, which is the failure that reads as confident.
   */
  carryingPriced: string[]
}

/**
 * @param rows   Latest-snapshot holdings rows. The caller must already have
 *               collapsed the dated series with `latestSnapshotRows`; passing
 *               every date would multiply the book by the number of dates.
 * @param marks  Canonical marks, normally `{ closes, now }`. Defaults to `{}`,
 *               under which `markFor` falls back to the stored mark — which
 *               preserves the previous behaviour exactly rather than changing
 *               it, so a caller that cannot read closes degrades instead of
 *               failing.
 */
export function buildBaselineHoldings(
  rows: readonly BaselineSourceRow[] | null | undefined,
  marks: BookMarks = {},
): BaselineResult {
  const list = rows ?? []
  // ONE clock reading for the whole derivation. Two `Date.now()` calls across
  // a loop is a race that only ever shows up as a flaky test.
  const now = marks.now ?? Date.now()

  const priced = list.map((h) => {
    const symbol = h.assets?.symbol ?? null
    const mark = markFor(h as unknown as HoldingRow, symbol, marks, now)
    const shares = Number(h.shares)
    const usable =
      mark.priced && mark.price > 0 && Number.isFinite(shares)
    return {
      row: h,
      symbol: symbol ?? '',
      shares: Number.isFinite(shares) ? shares : 0,
      price: usable ? mark.price : 0,
      value: usable ? shares * mark.price : 0,
      origin: mark.origin,
      usable,
    }
  })

  const totalValue = priced.reduce((s, p) => s + p.value, 0)

  const holdings: BaselineHolding[] = priced.map((p) => ({
    asset_id: p.row.asset_id,
    symbol: p.symbol,
    company_name: p.row.assets?.company_name ?? '',
    sector: p.row.assets?.sector ?? null,
    shares: p.shares,
    // The RESOLVED mark, so `price`, `value` and `weight` on this record are
    // all the same money. Persisting the carrying price beside a market value
    // is what made the old record self-contradictory.
    price: p.price,
    value: p.value,
    weight: totalValue > 0 ? (p.value / totalValue) * 100 : 0,
    as_of: p.row.date ?? null,
  }))

  return {
    holdings,
    totalValue,
    unpriced: priced.filter(p => !p.usable).map(p => p.symbol || p.row.asset_id),
    originsUsed: [...new Set(priced.filter(p => p.usable).map(p => p.origin))],
    // A security that fell back to its carrying price. Cash is excluded
    // because par IS its correct mark and `markFor` reports par as
    // `book_mark`; see the field's doc comment.
    carryingPriced: priced
      .filter(p => p.usable && p.origin === 'book_mark' && !isCashLine(p.symbol))
      .map(p => p.symbol || p.row.asset_id),
  }
}
