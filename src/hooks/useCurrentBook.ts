import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useOrganizationOptional } from '../contexts/OrganizationContext'
import { currentBook, type CurrentBook, type HoldingRow } from '../lib/holdings/portfolio-context'
import { fetchBookMarks, marksAssetsOf } from '../lib/portfolio/book-marks'
import { fetchUnappliedEvents } from '../lib/market-data/unapplied-events'

/**
 * The one current book every decision surface reads.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * "What do we hold right now" was being answered from a different source on
 * every surface: a snapshot frozen on the decision request, a JSONB baseline
 * stored on the simulation, a `current_position` frozen on the lab variant,
 * `portfolio_holdings`, and `portfolio_holdings_positions`. The PM's Decision
 * Inbox read a field nothing writes and fell back to `?? 0`, so 16 of 30
 * pending recommendations told the PM the book held none of the name.
 *
 * A stale baseline is not a cosmetic problem. Every delta framework computes
 * `target = current + delta`, so a wrong `current` produces a wrong target and
 * a wrong share count — and `assertSizingAgreesWithInput` cannot catch it,
 * because for a delta input the computed delta IS the input and agrees with
 * itself no matter what baseline it was added to.
 *
 * ── Why a shared query key ───────────────────────────────────────────────
 *
 * One org-scoped fetch, cached under one key, reused by every caller. Giving
 * each surface its own holdings query is how this table produced 33x read
 * amplification before; `staleTime` plus a single key means N surfaces cost
 * one request, not N.
 *
 * ── Three states, and only one of them is zero ───────────────────────────
 *
 * `weightOf` returns:
 *
 *   number  measured, and the book can support the claim
 *   0       the asset is ABSENT from the book — we genuinely hold none
 *   null    held, but its share is not knowable (no price, or too few
 *           positions for a percentage to mean anything)
 *
 * The defect this replaces collapsed the third case into the second. Callers
 * must render null as "unknown", never as 0.0%.
 */
export function useCurrentBook(options?: { enabled?: boolean }) {
  const currentOrgId = useOrganizationOptional()?.currentOrgId ?? null

  return useQuery<CurrentBook>({
    queryKey: ['current-book', currentOrgId],
    enabled: (options?.enabled ?? true) && !!currentOrgId,
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    queryFn: async () => {
      const { data } = await supabase
        .from('portfolio_holdings')
        // `current_symbol` is selected because the close lookup asks under the
        // TRADED ticker; without it a renamed position is unpriceable.
        .select('portfolio_id, asset_id, shares, price, date, assets(id, symbol, current_symbol, company_name), portfolios!inner(name, organization_id)')
        .eq('portfolios.organization_id', currentOrgId!)
        // Newest first, so a truncating limit drops the OLDEST rows rather
        // than an arbitrary slice. Unordered, `limit` cut a nondeterministic
        // set and the "latest snapshot" became whichever rows survived.
        .order('date', { ascending: false, nullsFirst: false })
        .limit(5000)

      /*
       * ── Valued at the market, like every other surface ──────────────────
       *
       * This call passed no marks, so `markFor` fell back to each row's
       * CARRYING price for the numerator and the denominator. That is the
       * basis every decision surface built on this hook was reading --
       * including the Decision Inbox weight and, through `basisFromBook`,
       * the approval preview.
       *
       * On Brightwater Global Equity it showed NVDA at 10.39% (137,223 at
       * cost 186.50) where the Portfolio lens and the asset page showed
       * 7.70% (the same shares at the 136.645 close). Same rows, same
       * arithmetic, different money.
       *
       * `resolveAcceptSizingBasis` now values the COMMIT through these same
       * canonical marks. Leaving this hook on carrying would have fixed the
       * write and left the preview promising a different trade -- the one
       * divergence this module exists to prevent -- so the two move together.
       */
      const rows = (data ?? []) as unknown as HoldingRow[]
      const marks = await fetchBookMarks(marksAssetsOf(data ?? []))

      // The date rule is applied inside `currentBook`, not here. Trusting the
      // caller to pre-filter is what produced 22 of 27 drifted query sites.
      return currentBook(rows, marks)
    },
  })
}

/**
 * Which of this book's symbols carry a verified unapplied corporate action.
 *
 * ── Why this is a hook beside the book and not a fetch inside a component ──
 *
 * The surface that needs this answer is the approval preview, which is
 * presentational and is tested without a query client. Fetching inside it
 * coupled a display component to the query infrastructure and broke its
 * whole suite.
 *
 * It also belongs here for a correctness reason rather than a tidiness one:
 * the preview and the commit must refuse in the same places. Reading the
 * registry next to the book means one answer is passed to the preview and
 * the same question is asked server-side on commit, instead of two surfaces
 * each deciding for themselves.
 *
 * ── What an empty set means ──────────────────────────────────────────────
 *
 * Nothing, on its own. `ok: false` from the registry also produces an empty
 * set, and callers that need to tell "nothing is outstanding" from "nothing
 * is known" must read `ok`. That distinction is the whole reason ROKU sat
 * mispriced for 35 days behind a safeguard that was working.
 */
export function useBookRegistry(
  book: CurrentBook | undefined,
  portfolioId?: string | null,
) {
  const positions = (book?.positions ?? []).filter(
    p => !portfolioId || p.portfolioId === portfolioId,
  )
  /*
   * Keyed on the asset ids actually being asked about, so switching
   * portfolios re-asks rather than serving another book's answer. Sorted,
   * because an unsorted key would make the same question look like a
   * different one on every render and refetch forever.
   */
  const key = positions.map(p => p.assetId).sort().join(',')

  return useQuery({
    queryKey: ['book-unapplied-events', portfolioId ?? 'all', key],
    enabled: positions.length > 0,
    staleTime: 5 * 60 * 1000,
    queryFn: () =>
      fetchUnappliedEvents(positions.map(p => ({ id: p.assetId, symbol: p.symbol }))),
  })
}

/**
 * Current weight for one (portfolio, asset) pair, preserving all three states.
 *
 * Returns `undefined` while the book has not loaded — distinct from both null
 * and 0, so a surface can show a skeleton rather than asserting "we hold
 * none" before it knows anything.
 */
export function weightOf(
  book: CurrentBook | undefined,
  portfolioId: string | null | undefined,
  assetId: string | null | undefined,
): number | null | undefined {
  if (!book) return undefined
  if (!portfolioId || !assetId) return null
  const position = book.byKey.get(`${portfolioId}:${assetId}`)
  // Absence IS the not-held answer. `portfolio-context` deliberately emits no
  // `held: false` record, because a falsy record is what the next reader
  // renders as 0.0% — which is exactly how a missing lookup became a factual
  // claim about the book.
  if (!position) return 0
  return position.weightPct
}
