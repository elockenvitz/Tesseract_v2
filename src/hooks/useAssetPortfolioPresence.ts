/**
 * Which books hold each asset, and at what weight.
 *
 * For All Assets, which listed every security in the universe and said nothing
 * about whether the firm owned any of them. A reader scanning 38 names could
 * not tell the 20 positions from the 18 watch-list names without opening each
 * one.
 *
 * ── Why this reads snapshots, and why that is the dangerous part ──────────
 *
 * `portfolio_holdings_positions` is SNAPSHOT-scoped: every row carries a
 * `snapshot_id`, and a portfolio accumulates one row set per upload. Summing
 * the table is therefore wrong by construction the moment a second snapshot
 * exists -- a position held in both appears twice and its weight doubles.
 * Staging holds exactly ONE snapshot today, so a naive sum is correct there and
 * would stay correct right up to the first re-upload.
 *
 * That is the "portfolio holdings collapse" defect class this repository
 * already carries, so this hook resolves the LATEST snapshot per portfolio
 * first and reads only those. The cost is one extra request; the alternative is
 * a weight that silently doubles.
 *
 * ── Why weights are never summed across books ─────────────────────────────
 *
 * A weight is a share of ONE book's market value. Two books' weights have
 * different denominators and adding them produces a number that is not a share
 * of anything. So an asset held in several books reports the LARGEST weight and
 * how many books hold it, and carries the per-book breakdown for a tooltip.
 * Market value, which does share a unit, is summed.
 *
 * ── Provenance ───────────────────────────────────────────────────────────
 *
 * `weight_pct` is read from the stored snapshot, NOT recomputed. On staging the
 * stored weights sum to 96.00 rather than 100, and that is reported as it
 * stands: normalising it here would invent precision the snapshot does not
 * have, and a figure a user sees must be traceable to its source.
 *
 * RLS posture: both tables' SELECT policies are organisation-scoped
 * (`organization_id = current_org_id()`), and both reads also carry an explicit
 * `organization_id` filter so they stay inside the tenant scan. No policy is
 * widened and nothing new is created.
 */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useOrganization } from '../contexts/OrganizationContext'

export interface BookWeight {
  portfolioId: string
  portfolioName: string
  weightPct: number | null
  marketValue: number | null
}

export interface AssetPortfolioPresence {
  /** How many of the organisation's books hold this asset. Never zero here. */
  bookCount: number
  /**
   * The LARGEST single-book weight, or null when no book records one.
   *
   * Not a sum. See the header: two books' weights have different denominators.
   */
  topWeightPct: number | null
  /** Summed across books, which is valid because it shares a unit. */
  totalMarketValue: number | null
  /** Per book, for a tooltip. Ordered by weight, largest first. */
  books: BookWeight[]
}

export type PresenceMap = Map<string, AssetPortfolioPresence>

/** Shared empty map, so a loading render does not churn referential identity. */
const EMPTY: PresenceMap = new Map()

export function useAssetPortfolioPresence(): {
  presence: PresenceMap
  isLoading: boolean
  /** True when the read failed. The caller must NOT render 0% as "not held". */
  failed: boolean
} {
  const { currentOrgId } = useOrganization()
  const orgId = currentOrgId

  const { data, isLoading, isError } = useQuery({
    queryKey: ['asset-portfolio-presence', orgId],
    enabled: !!orgId,
    staleTime: 60 * 1000,
    queryFn: async (): Promise<PresenceMap> => {
      /*
       * 1. Every snapshot for the org's books, newest first.
       *
       * `portfolios(name)` comes through the embed, whose own policy is
       * org-scoped. The name is wanted for the tooltip: "6.8% of Brightwater
       * Global Equity" is a fact, "6.8%" alone is a number with no referent.
       */
      const { data: snaps, error: snapErr } = await supabase
        .from('portfolio_holdings_snapshots')
        .select('id, portfolio_id, snapshot_date, portfolios(name)')
        .eq('organization_id', orgId!)
        .order('snapshot_date', { ascending: false })
      if (snapErr) throw new Error(snapErr.message)

      /*
       * The LATEST per portfolio, and only those.
       *
       * Ordered desc above, so the first time a portfolio_id is seen is its
       * newest snapshot. Taking all of them is the collapse defect.
       */
      const latestByPortfolio = new Map<string, { id: string; name: string }>()
      for (const s of (snaps || []) as Array<Record<string, any>>) {
        const pid = String(s.portfolio_id ?? '')
        if (!pid || latestByPortfolio.has(pid)) continue
        latestByPortfolio.set(pid, {
          id: String(s.id),
          name: String(s.portfolios?.name ?? 'Unnamed book'),
        })
      }
      if (latestByPortfolio.size === 0) return new Map()

      const snapshotIds = [...latestByPortfolio.values()].map((s) => s.id)

      // 2. The positions in exactly those snapshots.
      const { data: rows, error: rowErr } = await supabase
        .from('portfolio_holdings_positions')
        .select('asset_id, portfolio_id, weight_pct, market_value, snapshot_id')
        .eq('organization_id', orgId!)
        .in('snapshot_id', snapshotIds)
      if (rowErr) throw new Error(rowErr.message)

      const out: PresenceMap = new Map()
      for (const r of (rows || []) as Array<Record<string, any>>) {
        const assetId = String(r.asset_id ?? '')
        if (!assetId) continue
        const pid = String(r.portfolio_id ?? '')
        const w = r.weight_pct == null ? null : Number(r.weight_pct)
        const mv = r.market_value == null ? null : Number(r.market_value)

        const entry = out.get(assetId) ?? {
          bookCount: 0,
          topWeightPct: null,
          totalMarketValue: null,
          books: [],
        }
        entry.books.push({
          portfolioId: pid,
          portfolioName: latestByPortfolio.get(pid)?.name ?? 'Unnamed book',
          weightPct: Number.isFinite(w as number) ? (w as number) : null,
          marketValue: Number.isFinite(mv as number) ? (mv as number) : null,
        })
        out.set(assetId, entry)
      }

      for (const entry of out.values()) {
        entry.books.sort((a, b) => (b.weightPct ?? -1) - (a.weightPct ?? -1))
        entry.bookCount = entry.books.length
        const weights = entry.books
          .map((b) => b.weightPct)
          .filter((x): x is number => x != null)
        entry.topWeightPct = weights.length ? Math.max(...weights) : null
        const values = entry.books
          .map((b) => b.marketValue)
          .filter((x): x is number => x != null)
        entry.totalMarketValue = values.length
          ? values.reduce((s, x) => s + x, 0)
          : null
      }

      return out
    },
  })

  return {
    presence: data ?? EMPTY,
    isLoading,
    /*
     * Surfaced rather than swallowed. An absent entry means "not held", and a
     * failed read also produces absent entries -- so a caller that cannot tell
     * them apart will render every position in the book as unheld. The caller
     * must show nothing rather than "not held" when this is true.
     */
    failed: isError,
  }
}
