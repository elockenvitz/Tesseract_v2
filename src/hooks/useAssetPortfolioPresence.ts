/**
 * Which books hold each asset, and at what weight.
 *
 * For All Assets, which listed every security in the universe and said nothing
 * about whether the firm owned any of them. A reader scanning 38 names could
 * not tell the positions from the watch-list names without opening each one.
 *
 * ── Why this reads holdings and not the snapshot's stored weight ──────────
 *
 * The first version of this hook read `portfolio_holdings_positions.weight_pct`
 * directly, reasoning that a stored figure is the traceable one. It is
 * traceable, and it was still wrong to use, because it is a THIRD source for a
 * number two surfaces already agreed on. Measured on staging, MSFT came back
 * as:
 *
 *   9.00%  `portfolio_holdings_positions.weight_pct`, as stored
 *   9.38%  that same snapshot's own market_value / total_market_value
 *   9.32%  `largestWeightByAsset`, which Lists, Research and Ideas all use
 *
 * The stored weights are round numbers (9, 7.5, 7) summing to 96.00, so they
 * disagree with the snapshot's own market values -- they were seeded, not
 * computed. Shipping the first number would have put All Assets and Lists on
 * screen in the same session showing 9.0% and 9.32% for one position, which is
 * the identical defect class this session just fixed in the valuation columns:
 * two surfaces, two sources, one concept.
 *
 * So this uses `useHoldingsForAssets` + `weightsByAsset`, the canonical path.
 * `buildBook` behind it already reduces to the current snapshot, so the
 * holdings-collapse hazard -- summing a position that appears in two snapshots
 * -- is handled there rather than re-handled here. It also costs TWO FEWER
 * REQUESTS than the bespoke read it replaces, and shares a cache entry with
 * every other surface asking the same question.
 *
 * ── Why weights are never summed across books ─────────────────────────────
 *
 * A weight is a share of ONE book's market value. Two books' weights have
 * different denominators and adding them produces a number that is not a share
 * of anything. So an asset held in several books reports the LARGEST weight
 * and how many books hold it, matching what Lists shows. This is the same rule
 * `largestWeightByAsset` already documents.
 *
 * RLS posture: unchanged, and this hook performs no read of its own.
 * Everything comes from `useHoldingsForAssets`, whose posture is stated in
 * that file. No policy is added, changed or widened.
 */
import { useMemo } from 'react'
import { useHoldingsForAssets } from './useHoldingsForAssets'
import { weightsByAsset } from '../lib/portfolio/holdings'
import type { HoldingRow, BookMarks } from '../lib/portfolio/holdings'

export interface BookWeight {
  portfolioId: string
  portfolioName: string
  weightPct: number
}

export interface AssetPortfolioPresence {
  /** How many of the books the caller can see hold this asset. Never zero. */
  bookCount: number
  /**
   * The LARGEST single-book weight.
   *
   * Not a sum. See the header: two books' weights have different denominators.
   */
  topWeightPct: number
  /** Per book, for a tooltip. Ordered by weight, largest first. */
  books: BookWeight[]
}

export type PresenceMap = Map<string, AssetPortfolioPresence>

/** Shared empty map, so a loading render does not churn referential identity. */
const EMPTY: PresenceMap = new Map()

/**
 * The reduction, as a pure function, so a test can cover THE CODE THE PAGE
 * RUNS rather than two helpers compared to each other.
 *
 * The first version of the test asserted `weightsByAsset`'s per-book maximum
 * against `largestWeightByAsset` -- both from the same module, neither used by
 * this hook. It would have stayed green through a revert to the stored
 * `weight_pct`, which is the exact regression it was written to prevent. A
 * test that cannot observe its subject is decoration.
 */
export function presenceFrom(
  rows: readonly HoldingRow[],
  marks: BookMarks,
  bookNames: ReadonlyMap<string, string> = new Map(),
): PresenceMap {
  const out: PresenceMap = new Map()
  for (const [assetId, perPortfolio] of weightsByAsset(rows, marks)) {
    const books: BookWeight[] = []
    for (const [pid, w] of perPortfolio) {
      if (!Number.isFinite(w) || w <= 0) continue
      books.push({
        portfolioId: pid,
        portfolioName: bookNames.get(pid) ?? 'Unnamed book',
        weightPct: w,
      })
    }
    /*
     * A zero or non-finite weight in every book is not a position.
     * `largestWeightByAsset` makes the same judgement (`max > 0`), and
     * agreeing with it is the entire point of this file.
     */
    if (books.length === 0) continue
    books.sort((a, b) => b.weightPct - a.weightPct)
    out.set(assetId, {
      bookCount: books.length,
      topWeightPct: books[0].weightPct,
      books,
    })
  }
  return out
}

/**
 * @param assetIds the rows on screen. `useHoldingsForAssets` de-dupes and caps.
 */
export function useAssetPortfolioPresence(assetIds: string[]): {
  presence: PresenceMap
  /**
   * False once the holdings read has come back.
   *
   * `settled`, not a fetching flag: the distinction that matters to a caller
   * is "an absent entry means NOT HELD" versus "an absent entry means the
   * answer has not arrived", and a cell that renders a dash before the read
   * lands is a false statement about the book.
   */
  isLoading: boolean
} {
  const { rows, marks, settled } = useHoldingsForAssets(assetIds)

  /** portfolio id -> its name, from whatever the holdings read joined. */
  const bookNames = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of rows) {
      const name = (r as { portfolios?: { name?: string | null } }).portfolios?.name
      if (r.portfolio_id && name) m.set(r.portfolio_id, name)
    }
    return m
  }, [rows])

  const presence = useMemo(() => {
    const out = presenceFrom(rows, marks, bookNames)
    return out.size === 0 ? EMPTY : out
  }, [rows, marks, bookNames])

  return { presence, isLoading: !settled }
}
