/**
 * Every holding of every book that holds one of these assets.
 *
 * ── Why this is one hook and not two ─────────────────────────────────────
 *
 * Ideas and Research each need a weight for the names on screen, and a weight
 * cannot be computed from one position: the denominator is the whole book. So
 * both read `portfolio_holdings` twice -- which books hold these names, then
 * every line in those books -- and both had written that same pair of reads
 * out by hand, under two different query keys.
 *
 * Shape-identical code in two places is the drift this codebase keeps paying
 * for elsewhere (see the execute invalidation lists). Worse, the two could not
 * share a cache entry even when they were asking the identical question,
 * because the keys differed by lens rather than by question.
 *
 * The key here is the question -- the sorted asset ids -- so two lenses asking
 * about the same names get one request, and the lenses are left to derive their
 * own shapes from the same rows. Ideas wants rank and the book's distribution;
 * Research wants a single percentage. Those derivations stay where they are.
 *
 * ── RLS posture ──────────────────────────────────────────────────────────
 *
 * Unchanged. This is the same `portfolio_holdings` read both lenses already
 * made, through the same client and the same policies -- moved, not widened.
 * A reader who cannot see a book still gets none of its rows, and the weight
 * simply does not resolve.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { fetchLatestClosesForAssets } from '../lib/market-data/latest-closes'
import { currentRows, type HoldingRow, type BookMarks } from '../lib/portfolio/holdings'

export interface HoldingsForAssets {
  rows: HoldingRow[]
  /**
   * The market marks these rows are to be valued against.
   *
   * ── Why the marks come back from HERE ────────────────────────────────
   *
   * Ideas and Research both derive a weight from these rows, and a weight
   * derived without marks is a weight of CARRYING values -- a median 186 days
   * old on production. That is worse than a stale price, because a weight is a
   * RATIO: the staleness distorts this position's value AND the book NAV it is
   * divided by, and the two errors do not cancel, because the other lines in
   * the book went stale by different amounts.
   *
   * Each lens could have fetched its own closes. They must not, and that is
   * why this is a field rather than a second hook: two lenses fetching
   * independently would pin two different clocks, and the same name would
   * show one weight on an Ideas tile and a different one on a Research tile.
   * That is exactly the drift this hook was created to stop, now applied to
   * the price as well as to the rows.
   *
   * `closes` is null when the read fails. Every line then reports `book_mark`
   * with its real age -- the behaviour this surface always had, except visible
   * rather than silent.
   */
  marks: BookMarks
  /** False until the first real answer for the CURRENT id list has landed.
   *  Both lenses gate their final geometry on this, because the weight it
   *  produces is a sort input. */
  settled: boolean
}

/** What the query resolves to: the rows and the clock they were priced on. */
interface HoldingsPayload {
  rows: HoldingRow[]
  marks: BookMarks
}

/** Sorted and de-duplicated, so the key is the question rather than the order
 *  a particular lens happened to produce its ids in. */
export function assetIdKey(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((x): x is string => !!x))].sort()
}

export function useHoldingsForAssets(assetIds: string[]): HoldingsForAssets {
  const ids = useMemo(() => assetIdKey(assetIds), [assetIds])

  const { data, isFetching } = useQuery<HoldingsPayload>({
    // Canonical: not namespaced to a lens, because the answer is not.
    queryKey: ['portfolio-holdings', 'for-assets', ids.join('|')],
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
    /*
     * A holding does not change because a different name joined the list, so
     * the previous rows stay correct for the books they describe. Dropping
     * them to undefined re-sorted both galleries to a weightless order and
     * back again.
     */
    placeholderData: prev => prev,
    queryFn: async () => {
      const { data: mine, error } = await supabase
        .from('portfolio_holdings')
        .select('portfolio_id')
        .in('asset_id', ids)
      if (error) throw new Error(error.message)

      const books = [...new Set(((mine ?? []) as any[]).map(r => r.portfolio_id))]
      if (!books.length) return { rows: [], marks: { closes: null, now: Date.now() } }

      /*
       * The book's NAME comes along for the ride.
       *
       * A weight without the book it is a weight OF is not an exposure a reader
       * can act on -- "1.9%" answers nothing until it says 1.9% of what. Both
       * existing lenses ignore the extra field, so this is additive: same query
       * key, same rows, one more column on each.
       *
       * RLS posture: unchanged, and deliberately not widened. `portfolios` is
       * already org-and-membership gated and is read by name on the Portfolio,
       * Ideas and Research surfaces; a reader who cannot see a book gets a null
       * join here exactly as they get no holding rows from it, and the exposure
       * then renders without a name rather than failing.
       */
      const { data: rows, error: e2 } = await supabase
        .from('portfolio_holdings')
        // `assets` is joined for the SYMBOL, which is what a stored close is
        // keyed by, and for `current_symbol`, because a renamed position's
        // closes sit under the ticker it trades as today. Without both, this
        // read has no way to ask for a market price and every weight derived
        // from it can only be a carrying-value weight.
        .select('portfolio_id, asset_id, shares, price, cost, date, portfolios(name), assets(id, symbol, current_symbol, company_name, sector, industry)')
        .in('portfolio_id', books)
      if (e2) throw new Error(e2.message)

      const held = (rows ?? []) as unknown as HoldingRow[]

      /*
       * A failed close read is NOT fatal, and must not be: a weight is a sort
       * input on both lenses, and throwing here would empty the gallery
       * rather than degrade it. The book falls back to carrying values, and
       * every line reports `book_mark` with its real age.
       */
      const closes = await fetchLatestClosesForAssets(
        currentRows(held).map(r => r.assets ?? {}),
      ).catch(() => null)

      // One clock, read once, shared by both lenses and every book in the
      // answer. Two readings would be a race that can only ever disagree.
      return { rows: held, marks: { closes, now: Date.now() } }
    },
  })

  return {
    rows: data?.rows ?? [],
    // An absent payload means no marks, not stale marks from a previous
    // question. `closes: null` is the honest answer and `buildBook` handles it
    // by reporting `book_mark`.
    marks: data?.marks ?? { closes: null },
    settled: ids.length === 0 || (data !== undefined && !isFetching),
  }
}
