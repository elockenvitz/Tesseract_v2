/**
 * Everything a collapsed list row needs, read once for the whole list.
 *
 * A list is virtualised and can hold hundreds of names, so nothing here may be
 * per-row: five hooks for the table, not five hooks per line. Each source is
 * the canonical one already used elsewhere —
 *
 *   • work state    `useResearchScan` + `stateOf` (the real research lifecycle,
 *                   not list task metadata). It already folds in the
 *                   `thesis.reviewed` clock via `useThesisReviews`.
 *   • position      `useHoldingsForAssets` + `largestWeightByAsset`
 *   • sparkline     `useSparklines`
 *   • rating scales `useRatingScales`
 *
 * Ratings and price targets are the exception: there is no reusable batched
 * read for either. The pattern is currently inlined in `usePortfolioLenses`,
 * `useGlobalDecisionEngine`, `useDecisionEngine` and `useTodayEnrichment`, each
 * with its own shape. The two queries below are that read, parameterised by
 * asset id — a fifth copy would have been the wrong move, and a sixth is not
 * needed.
 *
 * RLS posture: unchanged. `analyst_ratings` and `analyst_price_targets` are
 * both org-scoped and already policy-gated on org membership; these reads add
 * the same `organization_id` filter the existing call sites use and request no
 * column that was not already readable. No policy is widened.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { useOrganization } from '../../contexts/OrganizationContext'
import { useResearchScan } from '../useDesktopResearch'
import { useIdeaScan } from '../useDesktopIdeas'
import { workStateFor, type WorkState } from '../../lib/lists/work-state'
import { useHoldingsForAssets, assetIdKey } from '../useHoldingsForAssets'
import { largestWeightByAsset, weightsByAsset } from '../../lib/portfolio/holdings'
import { useSparklines } from '../useSparklines'
import { useRatingScales, type ConvictionLevel } from '../useAnalystRatings'
import { stateOf, type ResearchState, type ResearchSubject } from '../../lib/desktop-research/model'
import { resolveValuationCases, type CaseAuthority } from '../../lib/valuation/case-resolution'
import { weightedScenarioValue } from '../../lib/valuation/weighted-scenarios'
import { FINAL_STAGE } from '../../lib/ideas/stage-model'

/**
 * How many names one list read will resolve.
 *
 * `.in()` goes into the query string, so an unbounded list would eventually
 * produce a request no proxy accepts. Rows past the cap render without these
 * signals rather than failing the whole read — the same tradeoff
 * `usePortfolioLenses` makes at 500.
 */
const MAX_IDS = 300

export interface ListRowSignal {
  /** Research-lifecycle state, or null when this asset is not in the scan. */
  state: ResearchState | null
  subject: ResearchSubject | null
  /**
   * What the Work column should say, in investment priority order.
   *
   * A live idea outranks a research fact — see `workStateFor`. Kept alongside
   * `state` rather than replacing it, because the expansion still needs the
   * raw research state for its own branching.
   */
  work: WorkState
  /**
   * The live idea on this name, if any. Already non-terminal and unparked.
   *
   * Carries what the Decision surface needs — who proposed it, when, at what
   * weight and why — so engaging a recommendation costs no further read.
   */
  idea: {
    id: string
    direction: string | null
    stage: string | null
    portfolioName: string | null
    proposedWeight: number | null
    rationale: string | null
    authorName: string | null
    createdAt: string | null
    conviction: string | null
  } | null
  /** Largest single-book weight, in percent. Absent when unheld. */
  weightPct: number | null
  /**
   * The book that carries `weightPct`, and how many others hold the name.
   *
   * A weight means nothing without the book it is a weight of. `bookCount` is
   * what lets the row say "+2 more" instead of implying the largest stake is the
   * only one.
   */
  bookName: string | null
  /**
   * The id of that same book.
   *
   * `bookName` alone cannot be navigated with. A row that sends the reader to
   * the Asset Page needs to name the book as the position context, and
   * `openAsset` takes an id -- so a surface holding only the name had to
   * either pass nothing or re-resolve the name to an id it already had.
   * `topId` was computed here and discarded.
   */
  bookId: string | null
  bookCount: number
  closes: number[] | null
  ratingValue: string | null
  ratingColor: string | null
  conviction: ConvictionLevel | null
  /**
   * The asset's probability-weighted valuation, or null when the cases do not
   * support one.
   *
   * NOT a row out of `analyst_price_targets`. It used to be: the read took one
   * arbitrary row per asset, and because a target row IS one scenario of a
   * ladder, the list published a single scenario as "the view". On staging
   * that rendered $NVDA at $85 (-28.7%) -- the BEAR case -- while the asset
   * header and ACT AI both said $160 (+33.8%) for the same three rows. MSFT
   * and UNH showed their Bull cases. Which one surfaced depended on an
   * `updated_at` tie, so it was not even consistently the bear or the bull.
   */
  targetPrice: number | null
  /** How many cases the weighted value spans. 0 when there is no value. */
  targetCaseCount: number
  /** Whose view it is. See `case-resolution.ts`. */
  targetAuthority: CaseAuthority | null
  /**
   * Why there is no weighted value, when there is none.
   *
   * Carried so a blank cell can be explained rather than read as "no research
   * exists". `weights_do_not_sum` in particular means the cases ARE there and
   * the set is incoherent, which is a research problem the reader can act on.
   */
  targetRefusal: string | null
}

const EMPTY: ListRowSignal = {
  state: null, subject: null, weightPct: null, closes: null,
  bookName: null, bookId: null, bookCount: 0,
  ratingValue: null, ratingColor: null, conviction: null, targetPrice: null,
  targetCaseCount: 0, targetAuthority: null, targetRefusal: null,
  work: { tier: 'clear', label: '', count: 0, secondary: null },
  idea: null,
}

interface RatingRow {
  asset_id: string
  rating_value: string
  rating_scale_id: string
  conviction: ConvictionLevel | null
  is_official: boolean | null
  updated_at: string
}

interface TargetRow {
  id: string
  asset_id: string
  user_id: string | null
  scenario_id: string | null
  price: number | string | null
  probability: number | string | null
  is_official: boolean | null
  created_at: string
  updated_at: string
  scenarios?: { name?: string | null } | null
}

/** One row of `coverage`, for resolving whose cases are the coverage case. */
interface CoverageRow {
  asset_id: string
  user_id: string | null
}

/**
 * Official wins; otherwise the most recently touched row.
 *
 * Rows arrive newest-first, so the first row for an asset is already the
 * newest — it is only displaced by an official one.
 */
function pickPerAsset<T extends { asset_id: string; is_official?: boolean | null }>(
  rows: T[],
): Map<string, T> {
  const out = new Map<string, T>()
  for (const row of rows) {
    const held = out.get(row.asset_id)
    if (!held) { out.set(row.asset_id, row); continue }
    if (row.is_official && !held.is_official) out.set(row.asset_id, row)
  }
  return out
}

function useBatchedRatings(ids: string[]) {
  const { currentOrgId } = useOrganization()
  const key = ids.join('|')
  return useQuery({
    queryKey: ['list-row-signals', 'ratings', currentOrgId, key],
    enabled: !!currentOrgId && ids.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: prev => prev,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('analyst_ratings')
        .select('asset_id, rating_value, rating_scale_id, conviction, is_official, updated_at')
        .eq('organization_id', currentOrgId!)
        .in('asset_id', ids)
        .order('updated_at', { ascending: false })
      if (error) throw new Error(error.message)
      return pickPerAsset((data ?? []) as RatingRow[])
    },
  })
}

/**
 * Every case row for these assets -- NOT one row per asset.
 *
 * The previous version selected `asset_id, price, is_official, updated_at`
 * and took one row per asset through `pickPerAsset`. That is correct for a
 * rating, where an analyst has one, and WRONG for a target, where a row is
 * one scenario of a ladder. It also selected neither `probability` nor
 * `scenario_id` nor `user_id`, so there was nothing to resolve the ladder
 * with even if the caller had wanted to.
 *
 * The resolution itself is `resolveValuationCases` + `weightedScenarioValue`,
 * the same pair the asset header and ACT AI use, so a list row and the asset
 * page cannot publish different numbers for the same three rows again.
 */
function useBatchedTargets(ids: string[]) {
  const { currentOrgId } = useOrganization()
  const key = ids.join('|')
  return useQuery({
    queryKey: ['list-row-signals', 'targets', currentOrgId, key],
    enabled: !!currentOrgId && ids.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: prev => prev,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('analyst_price_targets')
        .select('id, asset_id, user_id, scenario_id, price, probability, is_official, created_at, updated_at, scenarios(name)')
        .eq('organization_id', currentOrgId!)
        .in('asset_id', ids)
      if (error) throw new Error(error.message)
      // Grouped, not collapsed. The resolution needs the whole ladder.
      const byAsset = new Map<string, TargetRow[]>()
      for (const row of (data ?? []) as unknown as TargetRow[]) {
        const arr = byAsset.get(row.asset_id)
        if (arr) arr.push(row)
        else byAsset.set(row.asset_id, [row])
      }
      return byAsset
    },
  })
}

/**
 * Who currently covers each asset, so the resolution can tell a coverage case
 * from one analyst's own.
 *
 * Org-scoped by its policy AND by an explicit filter, so it stays inside the
 * tenant scan without an exemption.
 */
function useBatchedCoverage(ids: string[]) {
  const { currentOrgId } = useOrganization()
  const key = ids.join('|')
  return useQuery({
    queryKey: ['list-row-signals', 'coverage', currentOrgId, key],
    enabled: !!currentOrgId && ids.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: prev => prev,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('coverage')
        .select('asset_id, user_id')
        .eq('organization_id', currentOrgId!)
        .eq('is_active', true)
        .in('asset_id', ids)
      if (error) throw new Error(error.message)
      const out = new Map<string, string>()
      for (const row of (data ?? []) as CoverageRow[]) {
        if (row.asset_id && row.user_id && !out.has(row.asset_id)) {
          out.set(row.asset_id, row.user_id)
        }
      }
      return out
    },
  })
}

/**
 * @param assets the list's rows, as `ListTab` maps them (needs `id`, `symbol`)
 */
export function useListRowSignals(assets: Array<{ id?: string | null; symbol?: string | null }>) {
  // Sorted + de-duped, so scrolling and re-filtering reuse one cache entry
  // instead of issuing a fresh query per render order.
  const ids = useMemo(
    () => assetIdKey(assets.map(a => a?.id)).slice(0, MAX_IDS),
    [assets],
  )
  const symbols = useMemo(
    () => [...new Set(assets.map(a => a?.symbol).filter((s): s is string => !!s))].sort(),
    [assets],
  )

  const { subjects } = useResearchScan()
  // Org-wide and cached 60s, shared with Lists home's attention fold — so the
  // Work column learns about live ideas without a query of its own.
  const { ideas } = useIdeaScan()
  // `marks` rides along from the shared read so a list row's weight agrees
  // with the Ideas tile and the Research tile for the same name, against one
  // clock. Deriving a weight without them is deriving it from carrying
  // values, which distorts the ratio on both sides of the division.
  const { rows: holdingRows, marks: holdingMarks } = useHoldingsForAssets(ids)
  const sparklines = useSparklines(symbols)
  const { scales } = useRatingScales()
  const { data: ratings } = useBatchedRatings(ids)
  const { data: targets } = useBatchedTargets(ids)
  const { data: coveringByAsset } = useBatchedCoverage(ids)

  const subjectByAsset = useMemo(() => {
    const m = new Map<string, ResearchSubject>()
    for (const s of subjects ?? []) m.set(s.assetId, s)
    return m
  }, [subjects])

  /**
   * The idea that speaks for a name.
   *
   * Furthest through the lifecycle wins, so a name carrying both an exploratory
   * idea and one awaiting a decision reports the decision. `useIdeaScan` has
   * already dropped terminal and parked rows, so every candidate here is live.
   */
  const ideaByAsset = useMemo(() => {
    const m = new Map<string, NonNullable<ListRowSignal['idea']>>()
    for (const i of ideas ?? []) {
      if (!i.assetId) continue
      const held = m.get(i.assetId)
      const rank = (s: string | null) => (s === FINAL_STAGE ? 2 : 1)
      if (!held || rank(i.stage ?? null) > rank(held.stage)) {
        m.set(i.assetId, {
          id: i.id,
          direction: i.direction ?? null,
          stage: i.stage ?? null,
          portfolioName: i.portfolioName ?? null,
          proposedWeight: i.proposedWeight ?? null,
          rationale: i.thesis ?? null,
          authorName: i.authorName ?? null,
          createdAt: i.createdAt ?? null,
          conviction: i.conviction ?? null,
        })
      }
    }
    return m
  }, [ideas])

  const weights = useMemo(
    () => largestWeightByAsset(holdingRows, holdingMarks),
    [holdingRows, holdingMarks],
  )

  /** portfolio id → its name, from whatever the holdings read joined. */
  const bookNames = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of holdingRows) {
      const name = r.portfolios?.name
      if (r.portfolio_id && name) m.set(r.portfolio_id, name)
    }
    return m
  }, [holdingRows])

  /**
   * Which book carries the largest stake, and how many hold the name at all.
   *
   * `largestWeightByAsset` answers the number but discards which book it came
   * from, so the per-book map is read directly here rather than changing a
   * function four other surfaces depend on.
   */
  const exposure = useMemo(() => {
    const m = new Map<string, { bookName: string | null; bookId: string | null; bookCount: number }>()
    for (const [assetId, perPortfolio] of weightsByAsset(holdingRows, holdingMarks)) {
      let topId: string | null = null
      let top = -Infinity
      for (const [pid, w] of perPortfolio) {
        if (Number.isFinite(w) && w > top) { top = w; topId = pid }
      }
      m.set(assetId, {
        bookName: topId ? bookNames.get(topId) ?? null : null,
        bookId: topId,
        bookCount: perPortfolio.size,
      })
    }
    return m
  }, [holdingRows, holdingMarks, bookNames])

  /** value → colour, from whatever scale the rating was recorded against. */
  const colorFor = useMemo(() => {
    const m = new Map<string, string>()
    for (const scale of scales ?? []) {
      for (const v of scale.values ?? []) m.set(`${scale.id}:${v.value}`, v.color)
    }
    return m
  }, [scales])

  return useMemo(() => {
    const byAsset = new Map<string, ListRowSignal>()
    for (const asset of assets) {
      const id = asset?.id
      if (!id) continue
      const subject = subjectByAsset.get(id) ?? null
      const rating = ratings?.get(id) ?? null
      /*
       * The asset's view, resolved the same way the asset header resolves it.
       *
       * `resolveValuationCases` picks ONE author's ladder -- the covering
       * analyst's when they have one -- and collapses it to one row per
       * scenario. `weightedScenarioValue` then refuses unless every case
       * carries a weight and the weights sum to 100 within a point. A refusal
       * yields null here rather than a fallback row, because the fallback row
       * is precisely the bug: a single scenario presented as the view.
       */
      const caseRows = targets?.get(id) ?? []
      const resolved = resolveValuationCases(caseRows, {
        coveringUserId: coveringByAsset?.get(id) ?? null,
      })
      /* `null` price on purpose: only `value` is wanted here. The cell
         computes upside against the LIVE quote it already holds, which is the
         right price authority -- `assets.current_price` is a fossil. */
      const weighted = weightedScenarioValue(resolved.cases, null)
      const targetPrice = weighted.value ?? null
      const state = subject ? stateOf(subject) : null
      const idea = ideaByAsset.get(id) ?? null
      byAsset.set(id, {
        state,
        subject,
        idea,
        work: workStateFor(idea, state, subject?.newSinceReview ?? 0),
        weightPct: weights[id] ?? null,
        bookName: exposure.get(id)?.bookName ?? null,
        bookId: exposure.get(id)?.bookId ?? null,
        bookCount: exposure.get(id)?.bookCount ?? 0,
        closes: (asset?.symbol && sparklines[asset.symbol]?.closes) || null,
        ratingValue: rating?.rating_value ?? null,
        ratingColor: rating
          ? colorFor.get(`${rating.rating_scale_id}:${rating.rating_value}`) ?? null
          : null,
        conviction: rating?.conviction ?? null,
        targetPrice: targetPrice != null && Number.isFinite(targetPrice) ? targetPrice : null,
        targetCaseCount: weighted.value != null ? resolved.cases.length : 0,
        targetAuthority: resolved.cases.length > 0 ? resolved.authority : null,
        targetRefusal: weighted.value == null ? weighted.reason ?? null : null,
      })
    }
    return {
      /** Never null — an unknown asset reads as "nothing known", not a crash. */
      signalFor: (assetId?: string | null) =>
        (assetId && byAsset.get(assetId)) || EMPTY,
      /** Every resolved signal, for aggregates like the list header's pulse. */
      all: [...byAsset.values()],
      /** True once every name in the list was inside the id cap. */
      complete: ids.length >= assetIdKey(assets.map(a => a?.id)).length,
    }
  }, [assets, subjectByAsset, ideaByAsset, ratings, targets, coveringByAsset, weights, exposure, sparklines, colorFor, ids])
}
