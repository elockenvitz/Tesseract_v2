/**
 * Fetches the asset universe + joined screening data (price targets,
 * coverage) and applies a screen's criteria client-side. Returns a
 * shape assignable to the same `unfilteredAssets` array that manual
 * lists produce, so the table can render it unchanged.
 *
 * Per-row list attributes (_statusId, _assignee, _tags, etc.) are
 * intentionally nulled out — screens don't have stable list_item rows.
 *
 * ── Where the screenable fields come from ────────────────────────────
 *
 * Eight of the fields a saved screen can filter on used to be columns on
 * `assets`: priority, process_stage, completeness, thesis, where_different,
 * risks_to_thesis, quick_note and quick_note_updated_at. `assets` is one global
 * row per ticker, so those were a single value shared by every organisation —
 * a screen for "everything at Analysis stage with a thesis" was really
 * screening whatever the last writer in any tenant had set.
 *
 * The universe query is now global reference data only, and the proprietary
 * half arrives as a per-organisation overlay (`asset-overlay.ts`) that is
 * merged onto each row before the criteria run. Saved screens keep working
 * unchanged — the field keys the evaluator reads are identical — but they now
 * evaluate against THIS organisation's research and workflow state.
 *
 * A caller with no organisation gets an empty overlay, so a proprietary
 * criterion matches nothing rather than matching another tenant's data.
 */

import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { supabase } from '../../lib/supabase'
import { assetAccess } from '../../lib/market-data/supabase-asset-source'
import {
  evaluateCriteriaTri, countScreenResults,
  screenPriceBasis, screenUpsidePct,
} from '../../lib/lists/screen-evaluation'
import type { ScreenCriteria } from '../../lib/lists/screen-types'
import { useListPriceHistory } from './useListPriceHistory'
import { useLatestCloses } from './useLatestCloses'
import { useOrganizationOptional } from '../../contexts/OrganizationContext'
import { fetchAssetOverlays, applyAssetOverlay } from '../../lib/research/asset-overlay'
import { selectCurrentLadders, type TargetRow } from '../../lib/signals/current-ladder'

interface UseScreenResultsOptions {
  enabled: boolean
  criteria: ScreenCriteria | null | undefined
}

type PriceTargetRow = { asset_id: string; type: 'bull' | 'base' | 'bear'; price: number }

/**
 * The global reference columns the universe query selects.
 *
 * Kept as an array as well as a type because `assetAccess` takes the column
 * list as data, and a screen wants three columns (`current_price`,
 * `market_cap`, `created_at`) that identity resolution does not.
 */
const UNIVERSE_COLUMNS = [
  'id', 'symbol', 'company_name', 'current_price', 'market_cap',
  'sector', 'industry', 'country', 'exchange',
  'created_at', 'updated_at', 'created_by',
] as const

/**
 * Declared because the shared client is untyped, so a narrowed `.select()`
 * resolves to `never` and every downstream property read becomes an error.
 */
type UniverseAssetRow = {
  id: string
  symbol: string | null
  company_name: string | null
  current_price: number | null
  market_cap: number | null
  sector: string | null
  industry: string | null
  country: string | null
  exchange: string | null
  created_at: string | null
  updated_at: string | null
  created_by: string | null
}
type CoverageRow = { asset_id: string; analyst_name: string; user_id: string }

export function useScreenResults({ enabled, criteria }: UseScreenResultsOptions) {
  const currentOrgId = useOrganizationOptional()?.currentOrgId ?? null

  const { data: allAssets = [], isLoading: isLoadingAssets } = useQuery({
    queryKey: ['screen-asset-universe'],
    queryFn: async () => {
      /**
       * Global reference columns only. The eight proprietary ones this used to
       * request are revoked from `authenticated` at the column level, so asking
       * for them is not merely wrong — it fails the whole query.
       *
       * ── Why this is paged now ────────────────────────────────────────────
       *
       * A screen genuinely needs the whole universe: its criteria are
       * arbitrary and are evaluated here rather than in SQL. What it must not
       * do is ASSUME one request returns the whole universe. PostgREST caps a
       * response at 1,000 rows and answers HTTP 200, so past that size this
       * screened the first thousand tickers by symbol and reported a clean
       * result — a saved screen would silently stop matching anything late in
       * the alphabet, and nothing on screen would say so.
       *
       * `allRows` pages by keyset and throws rather than returning a prefix.
       * At today's 911 rows it is still exactly one request.
       */
      const rows = await assetAccess.allRows({ columns: UNIVERSE_COLUMNS })
      // Sorted here rather than by the server: keyset paging orders by `id`,
      // because `symbol` is not unique and a page boundary between two rows
      // sharing a ticker can drop one and repeat the other.
      return (rows as unknown as UniverseAssetRow[]).sort((a, b) =>
        (a.symbol ?? '').localeCompare(b.symbol ?? ''),
      )
    },
    enabled,
    staleTime: 60_000
  })

  const { data: priceTargets = [] } = useQuery({
    /* Org-scoped in the key because the canonical store IS org-scoped (the
     * legacy table's rows were too, but this query had no org in its key and
     * would have served one org's targets to the next). */
    queryKey: ['screen-price-targets', currentOrgId],
    queryFn: async () => {
      /*
       * ── Repointed from `price_targets` to the canonical store ─────────
       *
       * An asset's cases live in `analyst_price_targets`. That is where the
       * dashboard signal cards, the list row signals, the Asset Workspace,
       * the mobile lenses, Ideas, Capture and the outcome history chart all
       * read, and `asset-page-trust.test.ts` records `price_targets` as the
       * LEGACY ladder table, inert and pending removal -- its only writers,
       * `handlePriceTargetSave` and the two mutations it reaches, are
       * callerless.
       *
       * This query was the last live reader of the legacy table, so screening
       * criteria were computed from a second, frozen set of targets while
       * every other surface read the real ones. Two stores, two answers to
       * "what is the case", and the screen quietly used the stale one.
       *
       * The case name comes from `scenarios` (global reference data, no
       * organization column by design) rather than a `type` column, so it is
       * read through an embedded `!inner` join and lowercased below. No
       * expression goes in `select` -- PostgREST truncates computed columns.
       */
      /*
       * ── The author rule applies here too (2026-12-16) ──────────────────
       *
       * This query used to select `asset_id, price, scenarios!inner(name)` and
       * flatMap EVERY row into a screening criterion. Two consequences, both
       * live:
       *
       *   - every generation of a case screened, not just the current one, so
       *     a 2025 bull target an analyst has since revised down still matched
       *     a "bull above X" screen;
       *   - every ANALYST's rows screened together, so an asset matched on a
       *     colleague's bull case beside its own bear case -- the same
       *     cross-author mixing corrected in `selectCurrentLadders`.
       *
       * Measured on production 2026-12-16: 5 assets carry priced rows from
       * more than one analyst, $AAPL from three.
       *
       * So the rows go through the canonical selector rather than a fourth
       * local convention. `user_id`, `is_official`, `updated_at`, `created_at`
       * and `id` are selected because that is what the precedence needs -- the
       * previous select named none of them, which is why no author rule could
       * have been applied downstream even if somebody had wanted one.
       */
      /*
       * ── Org-scoped explicitly, not by RLS alone ──────────────────────────
       *
       * This query was ALWAYS unscoped. It carried `currentOrgId` in its cache
       * key and said "the canonical store IS org-scoped" three lines above,
       * and then filtered on nothing -- relying entirely on RLS, exactly as
       * the coverage query below it used to before it was given the same
       * filter for the same reason.
       *
       * The org-scope scanner did not catch it, and the way it missed it is
       * worth recording: its 40-line window from this `.from(` reached the
       * COVERAGE query's `.eq('organization_id', ...)` further down the file
       * and accepted that as proof THIS query was scoped. Widening the select
       * for the author rule pushed that unrelated match out of the window, so
       * the scanner started reporting a defect that had been there all along.
       * It looked like a regression in CI and was not one -- see the gate
       * finding recorded with this change.
       *
       * `organization_id` is NOT NULL on all production rows, so filtering is
       * safe and does not hide data. `enabled` now waits for the org id for
       * the same reason the coverage query does: without it the filter would
       * be `.eq('organization_id', null)` and screen nothing.
       */
      const { data, error } = await supabase
        .from('analyst_price_targets')
        .select('id, asset_id, scenario_id, price, user_id, is_official, updated_at, created_at, scenarios!inner(name)')
        .eq('organization_id', currentOrgId!)
      if (error) throw error

      /*
       * `selectCurrentLadders` skips rows with no ticker, because a feed card
       * has nothing to name without one. This screen never reads the symbol --
       * it emits only asset_id, type and price -- so the asset id stands in
       * for it. That keeps every asset in scope while reusing the selector
       * verbatim instead of copying its precedence into this file.
       */
      const ladderRows = (data ?? []).map((row) => {
        const r = row as unknown as TargetRow & { asset_id: string | null }
        return {
          ...r,
          assets: { id: String(r.asset_id ?? ''), symbol: String(r.asset_id ?? ''), company_name: null },
        } as TargetRow
      })

      return selectCurrentLadders(ladderRows).flatMap((ladder) =>
        /*
         * Not gated on `ladder.valid`. Validity means "describes a range",
         * which is what a feed CARD needs; a screen criterion is per-case, so
         * a single coherent case still screens. What it must not do is screen
         * on a case that is somebody else's.
         */
        ladder.cases.flatMap((c) => {
          /* Only the three case names screen. Anything else is a scenario this
           * screen has no criterion for, and inventing one would be worse than
           * omitting it. */
          const name = c.name.toLowerCase()
          if (name !== 'bull' && name !== 'base' && name !== 'bear') return []
          if (!Number.isFinite(c.price)) return []
          return [{
            asset_id: ladder.assetId,
            type: name as PriceTargetRow['type'],
            price: c.price,
          }]
        }),
      ) as PriceTargetRow[]
    },
    enabled: enabled && !!currentOrgId,
    staleTime: 60_000
  })

  // Coverage feeds three screen criteria (has_coverage, analyst_name,
  // coverage_count), so it is as much a per-organisation overlay as research is
  // — an analyst-name screen matching another firm's analysts is the same
  // defect in a different column. This query was unscoped and relying on RLS
  // alone; organization_id is NOT NULL on all production rows, so filtering is
  // exact rather than best-effort.
  const { data: coverage = [] } = useQuery({
    queryKey: ['screen-coverage', currentOrgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('coverage')
        .select('asset_id, analyst_name, user_id')
        .eq('organization_id', currentOrgId!)
      if (error) throw error
      return (data ?? []) as CoverageRow[]
    },
    enabled: enabled && !!currentOrgId,
    staleTime: 60_000
  })

  // This organisation's research and workflow state for the same universe.
  // Keyed on the org so switching organisations refetches rather than showing
  // the previous tenant's overlay from cache.
  const { data: overlays } = useQuery({
    queryKey: ['screen-asset-overlay', currentOrgId, allAssets.length, priceTargets.length],
    queryFn: () => fetchAssetOverlays(allAssets.map(a => a.id), currentOrgId, priceTargets),
    enabled: enabled && !!currentOrgId && allAssets.length > 0,
    staleTime: 60_000
  })

  // Build per-asset aggregates from the joined data
  const joined = useMemo(() => {
    const targetsByAsset = new Map<string, PriceTargetRow[]>()
    for (const t of priceTargets) {
      const arr = targetsByAsset.get(t.asset_id) ?? []
      arr.push(t)
      targetsByAsset.set(t.asset_id, arr)
    }
    const coverageByAsset = new Map<string, CoverageRow[]>()
    for (const c of coverage) {
      const arr = coverageByAsset.get(c.asset_id) ?? []
      arr.push(c)
      coverageByAsset.set(c.asset_id, arr)
    }
    return { targetsByAsset, coverageByAsset }
  }, [priceTargets, coverage])

  // Enrich each asset with screening-friendly derived fields
  /*
   * ── The price a screen compares against ──────────────────────────────
   *
   * This used to read `assets.current_price`, which is a fossil: 0 of the 39
   * registered securities on staging carry a value in that column. Every
   * expected-return field therefore divided by null and came back null, so
   * "internal expected return above 15%" — the differentiated field this
   * product screens on — matched nothing, for every security, silently.
   *
   * `useListPriceHistory` reads `price_history_cache`, which is the same
   * table the List rows, the Market column and the opened inspector chart
   * read. Sourcing the price here means a screen cannot disagree with the
   * row it renders.
   *
   * It is a DAILY CLOSE, not an intraday quote. Expected return computed
   * against it is a return against the last close, which is the right basis
   * for a screen (a screen is not a trade ticket) but must not be described
   * as a live number anywhere it surfaces.
   *
   * The hook budgets at MAX_SYMBOLS=48 names. Staging's universe is 39, so
   * every security is covered; production's is ~911, where most will come
   * back `covered: false`. That is deliberately NOT the same as "no price":
   * an uncovered symbol yields null below and lands in insufficient-data,
   * never in a match and never in a definitive failure.
   */
  const symbols = useMemo(
    () => allAssets.map(a => (a as { symbol?: string | null }).symbol),
    [allAssets],
  )
  const { marketFor, isLoading: isLoadingPrices } = useListPriceHistory(symbols, { enabled })

  /*
   * ── The price basis for the WHOLE universe, not the first 48 ──────────
   *
   * `useListPriceHistory` fetches ~130 closes per name and stops at 48,
   * which is right for a list and wrong for a screen: past the 48th name
   * every price condition answered "insufficient data" because the READ
   * had stopped, not because the security was unpriced. Those two are the
   * exact pair this engine exists to tell apart.
   *
   * `useLatestCloses` reads a ten-day window across every symbol instead
   * of a long series per symbol, and reduces to the newest close each. On
   * production that is ~1,608 rows for all 216 priced securities — fewer
   * than the old 48-name read, covering the entire universe.
   *
   * The series hook stays for `_return1M` / `_return6M`, which genuinely
   * need more than one point. Those two remain limited to its budget and
   * say so through `_priceCovered`.
   */
  const latest = useLatestCloses(symbols, { enabled })

  const enriched = useMemo(() => allAssets.map(globalAsset => {
    // Global reference row + this organisation's overlay, merged explicitly.
    // No overlay (no org, or nothing recorded) leaves every proprietary field
    // null, which is what makes a screen on another tenant's research return
    // nothing rather than something.
    const a = applyAssetOverlay(globalAsset, overlays?.get(globalAsset.id))
    const targets = joined.targetsByAsset.get(a.id) ?? []
    const bull = targets.find(t => t.type === 'bull')
    const base = targets.find(t => t.type === 'base')
    const bear = targets.find(t => t.type === 'bear')
    const cov = joined.coverageByAsset.get(a.id) ?? []

    const market = marketFor(a.symbol)
    /*
     * The whole-universe read FIRST, the series read only as a fallback.
     *
     * Both read `price_history_cache` and both yield a daily close, so
     * they cannot disagree about what the price is — only about whether
     * they have one. `useLatestCloses` has one for every priced security;
     * the series hook has one for the first 48. Preferring the former is
     * what makes a price condition evaluable past the 48th row.
     */
    const latestClose = latest.closeFor(a.symbol)
    const price = latestClose
      ? screenPriceBasis({ lastClose: latestClose })
      : screenPriceBasis(market)
    const ageDays = latestClose ? latest.ageFor(a.symbol) : market.ageDays
    const upsidePct = (targetPrice: number | undefined) =>
      screenUpsidePct(targetPrice, price)

    return {
      ...a,
      // Market data, from the same cache the row's Market column draws.
      // `m1`/`m6` carry their own refusal reason when there is no series;
      // taking `.pct` keeps null as null rather than coercing it to 0.
      _lastClose: price,
      _priceAgeDays: ageDays,
      /*
       * The two SERIES fields. These still come from the capped read,
       * because a 1M or 6M return needs a point ~30 or ~180 days back as
       * well as today's. Past its budget they are null — insufficient
       * data, never a zero return.
       */
      _return1M: market.m1.pct,
      _return6M: market.m6.pct,
      /**
       * Whether this security has a usable close AT ALL.
       *
       * Was `market.covered`, which meant "inside the first 48 symbols" —
       * so it reported "no price" for securities that were priced and
       * merely unread. It now reflects the whole-universe read, so false
       * means the cache genuinely holds no recent close for this name.
       * On production that is the ordinary case for ~696 of 912 assets.
       */
      _priceCovered: (latestClose || market.covered) ? 'yes' : null,
      _bullTargetPrice: bull?.price ?? null,
      _baseTargetPrice: base?.price ?? null,
      _bearTargetPrice: bear?.price ?? null,
      _bullUpsidePct: upsidePct(bull?.price),
      _baseUpsidePct: upsidePct(base?.price),
      _bearUpsidePct: upsidePct(bear?.price),
      _hasAnyTarget: targets.length > 0 ? 'yes' : null,
      _hasBullTarget: bull ? 'yes' : null,
      _hasBaseTarget: base ? 'yes' : null,
      _hasBearTarget: bear ? 'yes' : null,
      _analystNames: cov.map(c => c.analyst_name).join(', ') || null,
      _hasCoverage: cov.length > 0 ? 'yes' : null,
      _coverageCount: cov.length
    }
  }), [allAssets, joined, overlays, marketFor, latest])

  const matching = useMemo(() => {
    if (!enabled || !criteria) return []
    // `=== true` and nothing else. A security whose conditions could not be
    // evaluated is reported separately (see `counts`), never filtered in.
    return enriched.filter(a => evaluateCriteriaTri(a, criteria) === true)
  }, [enriched, criteria, enabled])

  /*
   * Every security in exactly one bucket, so the result bar can state what
   * it actually evaluated: matched + failed + insufficient === total. A bar
   * that reports only "12 matches of 39" invites the reader to assume the
   * other 27 were tested and failed.
   */
  const counts = useMemo(
    () => countScreenResults(enriched, criteria),
    [enriched, criteria],
  )

  /** The securities a condition could not be decided for. */
  const insufficient = useMemo(() => {
    if (!enabled || !criteria) return []
    return enriched.filter(a => evaluateCriteriaTri(a, criteria) === null)
  }, [enriched, criteria, enabled])

  /*
   * Shape to match the `unfilteredAssets` contract in ListTab.
   *
   * `_rowId` is prefixed `screen:` precisely because these rows are NOT
   * `asset_list_items`: a mutation that treated one as a list row would
   * look up an id that cannot exist rather than find a real membership.
   * Every list-membership attribute is null for the same reason — a
   * security's presence in a screen result is not something anyone added.
   */
  const shapeRow = useCallback((a: any) => ({
    ...a,
    _rowId: `screen:${a.id}`,
    _sortOrder: null,
    _addedAt: null,
    _addedBy: null,
    _addedByUser: null,
    _listNotes: null,
    _listGroupId: null,
    _assigneeId: null,
    _assignee: null,
    _statusId: null,
    _status: null,
    _dueDate: null,
    _isFlagged: false,
    _tags: [] as Array<{ id: string; name: string; color: string }>
  }), [])

  const assets = useMemo(() => matching.map(shapeRow), [matching, shapeRow])
  const universeRows = useMemo(() => enriched.map(shapeRow), [enriched, shapeRow])

  return {
    assets,
    /*
     * The whole enriched universe, screened or not.
     *
     * `assets` is the MATCHES, and `matching` is deliberately empty when
     * there are no criteria — a saved screen with no rules should show
     * nothing rather than silently become "every security". All Assets
     * needs the opposite default: no criteria there means the universe, so
     * it reads this instead. Same rows, same enrichment, same engine; only
     * the empty-criteria case differs, and each surface states its own.
     */
    universe: universeRows,
    isLoading: isLoadingAssets || isLoadingPrices || latest.isLoading,
    rawCount: allAssets.length,
    matchCount: matching.length,
    /** Matched / failed / insufficient, summing to the evaluated universe. */
    counts,
    /** Rows whose verdict was indeterminate, for the insufficient-data view. */
    insufficient,
  }
}
