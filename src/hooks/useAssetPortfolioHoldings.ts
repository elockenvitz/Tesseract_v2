/**
 * Which books hold this asset, and at what size — the CURRENT position in each.
 *
 * ── Why this is a hook and not two copies of a query ─────────────────────
 *
 * `ContentTile.tsx` and `OutdatedStageView.tsx` each carried their own copy
 * of this read. Not similar copies: the same select, the same per-row map,
 * the same `cost / shares`, and the same React Query key
 * `['asset-portfolio-holdings', assetId]`. Two query functions under one key
 * is a cache-contract violation on its own -- whichever mounts first wins and
 * the other reads its rows -- and both copies carried the same defect.
 *
 * ── The defect ───────────────────────────────────────────────────────────
 *
 * `portfolio_holdings` is a series of dated snapshots: UNIQUE is
 * (portfolio_id, asset_id, date), and `date` defaults to CURRENT_DATE, so a
 * book carries one row per asset per day it was written. Both copies selected
 * every row for the asset, ordered by date, and rendered one card PER ROW --
 * each labelled with the book's name and a market value.
 *
 * Measured against production on 30 Nov 2026: Global Equity Core holds AAPL
 * at 21,701 shares dated the 29th and 8,138 dated the 30th, after the trim
 * settled. Both surfaces drew "Global Equity Core - 21,701 shares -
 * $6,000,109" and "Global Equity Core - 8,138 shares - $2,250,076" as two
 * concurrent positions in the same book. Vision Fund 10K carries two dates
 * for all 29 of its names.
 *
 * Ordering is not deduplication. `currentHoldings` is the shared reduction --
 * newest row per (portfolio, asset) -- and it requires the newest-first order
 * this query asks for; it deliberately does not re-sort, so a query that
 * forgot to order fails loudly instead of being papered over.
 *
 * RLS posture: unchanged. This is the same select both components already
 * issued, against `portfolio_holdings` with its existing policies and the
 * `portfolios` name join that is org-and-membership gated. A reader who
 * cannot see a book gets no rows from it, exactly as before.
 */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { currentHoldings } from '../lib/portfolio/currentHoldings'

export interface AssetPortfolioHolding {
  portfolio_id: string
  portfolio_name: string
  shares: number
  price: number
  /**
   * Per share, as stored.
   *
   * Both callers rendered `cost / shares`, which divides a per-share figure
   * by the share count: AAPL's $276.49 came out as $0.03 and formatted as
   * $0. `portfolio_holdings.cost` is per-share by design --
   * `lib/portfolio/holdings.ts` reads it straight into `avgCost`.
   */
  cost: number
  /** The snapshot date this position is AS OF. */
  as_of: string | null
  weight: number
  benchmark_weight: number
  active_weight: number
  last_updated: string
}

/**
 * One snapshot row as this select returns it.
 *
 * Narrow on purpose: it names only the fields the reduction keys on and the
 * ones mapped below, so a typo in a field name is a type error rather than
 * an `undefined` that renders as $0.
 */
interface HoldingRow {
  portfolio_id: string
  asset_id: string | null
  shares: number | string | null
  price: number | string | null
  cost: number | string | null
  date: string | null
  updated_at: string
  portfolios?: { name?: string | null } | null
}

/** Rows ordered newest-first, reduced to one per (book, asset). */
export async function fetchAssetPortfolioHoldings(
  assetId: string,
): Promise<AssetPortfolioHolding[]> {
  const { data, error } = await supabase
    .from('portfolio_holdings')
    .select(`
      *,
      portfolios:portfolio_id (
        name
      )
    `)
    .eq('asset_id', assetId)
    // Newest first, which is what `currentHoldings` requires below.
    .order('date', { ascending: false, nullsFirst: false })

  if (error) throw error

  // Scope is 'portfolio-asset': this read spans every book the reader can
  // see, and keying on the asset alone would collapse a name held in two
  // books down to one line.
  const current = currentHoldings(
    (data ?? []) as unknown as HoldingRow[],
    'portfolio-asset',
  )

  return current.map(holding => ({
    portfolio_id: holding.portfolio_id,
    portfolio_name: holding.portfolios?.name || 'Unknown Portfolio',
    shares: Number(holding.shares || 0),
    price: Number(holding.price || 0),
    cost: Number(holding.cost || 0),
    as_of: holding.date ?? null,
    // Not derivable from these rows: a weight needs the book's total value
    // and a benchmark. Both callers have always rendered zero here, and this
    // change does not invent a figure to fill the gap.
    weight: 0,
    benchmark_weight: 0,
    active_weight: 0,
    last_updated: holding.updated_at,
  }))
}

export function useAssetPortfolioHoldings(assetId?: string, enabled = true) {
  return useQuery({
    queryKey: ['asset-portfolio-holdings', assetId],
    queryFn: () => fetchAssetPortfolioHoldings(assetId!),
    enabled: !!assetId && enabled,
  })
}
