/**
 * AssetsListPage - All Assets view
 *
 * Simple page that displays all assets in the platform using AssetTableView.
 * This is the default "All Assets" list available to all users.
 */

import { useState, useCallback, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { AllAssetsSurface } from '../components/lists/AllAssetsSurface'
import { useScreenResults } from '../hooks/lists/useScreenResults'
import type { ScreenCriteria } from '../lib/lists/screen-types'
import { readAllAssetsScreen, writeAllAssetsScreen } from '../lib/lists/all-assets-screen-store'
import { useOrganizationOptional } from '../contexts/OrganizationContext'
import { MobileAssetsList } from '../components/mobile/MobileAssetsList'
import { useIsMobile } from '../hooks/useMediaQuery'
import { ListSkeleton } from '../components/common/LoadingSkeleton'
import { ASSET_REFERENCE_SELECT } from '../lib/assets/asset-columns'

interface AssetsListPageProps {
  onAssetSelect?: (asset: any) => void
}

/**
 * The column that carries the row action. `AssetTableView` renders
 * `renderRowActions` only in a cell whose column id is `actions`, and no such
 * column was defined ANYWHERE in the codebase — the prop and both of its
 * render branches were dead. Defining it here is what makes them live.
 *
 * Deliberately narrow: not sortable, not pinned, no label. A header word over
 * a single icon costs a column of width and says nothing the icon does not.
 */
export const OPEN_COLUMN = {
  id: 'actions',
  label: '',
  visible: true,
  width: 44,
  minWidth: 44,
  sortable: false,
  pinned: false,
  category: 'core' as const,
  align: 'right' as const,
}

/**
 * Open the dedicated Asset Page for a row.
 *
 * ── Why this is here at all ──────────────────────────────────────────────
 *
 * Clicking a ticker in All Assets opens the INLINE Asset Workspace — the
 * Price/Holdings/Profile panel with a chart. That is the right default: most
 * visits to this table are "remind me what this is", and the workspace
 * answers that without losing the reader's place in the list.
 *
 * But it was the ONLY destination. The dedicated Asset Page — Overview,
 * Research, Work, History — was reachable from portfolio positions, the
 * coverage matrix, the attention feed, global search and mobile, and NOT
 * from the surface that lists every asset. A reader who wanted to do work on
 * a name had to leave this table and find another route to it.
 *
 * These are two different products on purpose. The workspace is contextual
 * and transient; the Asset Page is where research and decisions live. This
 * adds the second door without changing what the first one does.
 *
 * ── Why a window event ───────────────────────────────────────────────────
 *
 * `navigate-to-asset` is the existing route the coverage matrix already uses
 * (CoverageMatrixView.tsx:554). Its listener lives on `DashboardPage`, and
 * `AssetsListPage` is rendered INSIDE `DashboardPage` (line 1247), so the
 * listener is mounted whenever this table is on screen. Checked rather than
 * assumed: an event with no listener is a documented failure mode here, and
 * it fails silently, which is the worst way for a button to be broken.
 */
export const ASSET_PAGE_NAV_EVENT = 'navigate-to-asset'

export function openAssetPage(asset: any) {
  window.dispatchEvent(new CustomEvent(ASSET_PAGE_NAV_EVENT, {
    detail: {
      type: 'asset',
      id: asset.id,
      title: asset.symbol,
      data: { id: asset.id, symbol: asset.symbol, company_name: asset.company_name },
    },
  }))
}

export function AssetsListPage({ onAssetSelect }: AssetsListPageProps) {
  // AssetTableView is a configurable spreadsheet — user-chosen columns, AI
  // columns, three densities, spreadsheet keyboard navigation. None of that
  // resolves to 390px, and unlike a simulation grid this one is read to find a
  // name rather than to compare numbers across rows, which is a list's job.
  const isMobileViewport = useIsMobile()
  /*
   * How many rows survive the table's own search and filters.
   *
   * Declared HERE, above the early returns below, not beside the header
   * that uses it: this component returns early for the mobile, loading
   * and error branches, and a hook after those runs conditionally.
   *
   * `null` until the table reports once, so the header shows the total
   * instead of flashing a zero on first paint.
   */
  /*
   * The visible-row count and ids used to be reported UP from the table so
   * this header could render them and the Save-as-list button. The surface
   * owns both now — it knows its own screen, lens and filters — so the
   * header states the universe total and nothing it would have to guess.
   */
  // Fetch all assets
  const { data: assets, isLoading } = useQuery({
    queryKey: ['all-assets'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('assets')
        .select(ASSET_REFERENCE_SELECT)
        .order('updated_at', { ascending: false })

      if (error) throw error
      return data || []
    },
    staleTime: 30 * 1000, // 30 seconds
  })

  /*
   * Which books hold each name, from the SAME helper Lists, Research and Ideas
   * use -- not a second source for a number they already agree on. See the
   * hook's header for the three different figures MSFT produced before this.
   *
   * Keyed on the ids actually on screen, so it shares a cache entry with every
   * other surface asking about the same names.
   */
  /* The surface reads portfolio presence itself, for the EXPOSURE column. */

  /*
   * ── Screening reads the canonical universe, not this page's copy ──────
   *
   * `useScreenResults` is the same hook a saved screen uses. It pages the
   * whole `assets` table and enriches each row with the proprietary fields
   * the registry exposes, then filters with the deterministic three-valued
   * engine. Using it here means All Assets and a saved screen evaluate the
   * SAME criteria against the SAME rows through the SAME code — §15's one
   * registry and one engine, enforced by there being only one of each.
   *
   * `criteria` is surface state. All Assets has no `asset_lists` row to
   * persist it to, and must not acquire one; a reader who wants to keep a
   * screen saves it as a list, which creates a real row.
   */
  const currentOrgId = useOrganizationOptional()?.currentOrgId ?? null
  /*
   * Seeded from the session store and written back on every change.
   *
   * Plain `useState(null)` lost the screen whenever this page remounted —
   * switching workspace tabs and back was enough, and the reader watched
   * "14 / 39 match" silently become every security. Keyed by organisation,
   * so switching tenant yields an empty screen rather than one tenant's
   * thresholds applied to another's rows.
   */
  const [criteria, setCriteriaState] = useState<ScreenCriteria | null>(
    () => readAllAssetsScreen(currentOrgId),
  )
  /*
   * The revision is what makes a late ACT AI answer detectable. It bumps
   * on every change from any source — the builder, a proposal, an undo —
   * so an answer prepared against an older screen is refused rather than
   * applied over work the reader did while the model was thinking.
   */
  const [revision, setRevision] = useState(0)
  const setCriteria = useCallback((next: ScreenCriteria | null) => {
    setCriteriaState(next)
    setRevision(r => r + 1)
    writeAllAssetsScreen(currentOrgId, next)
  }, [currentOrgId])

  /* The reader switched organisation: adopt that organisation's screen. */
  useEffect(() => {
    setCriteriaState(readAllAssetsScreen(currentOrgId))
    setRevision(r => r + 1)
  }, [currentOrgId])
  const {
    assets: screenMatches,
    universe: screenUniverse,
    isLoading: isLoadingScreen,
    rawCount: screenUniverseCount,
    matchCount: screenMatchCount,
    counts: screenCounts,
  } = useScreenResults({ enabled: true, criteria })

  /*
   * No criteria means the whole universe HERE, and nothing on a saved
   * screen. Both are deliberate, and the difference is stated rather than
   * inferred: a reader opening All Assets expects every security; a reader
   * opening a screen they saved expects the securities it selects, and an
   * empty rule set selecting all of them would be a silent reset.
   */
  const hasCriteria = !!criteria && criteria.rules.length > 0
  const surfaceAssets = hasCriteria ? screenMatches : screenUniverse

  /*
   * The portfolio HELD and WEIGHT columns, their comparators and their
   * cell renderer lived here to extend a bare `AssetTableView`.
   *
   * The Lists surface carries portfolio context itself, in the EXPOSURE
   * column, from the same `useAssetPortfolioPresence` helper — so keeping
   * these would have put a second weight figure on the same row, computed
   * by a different path. One surface, one number.
   */

  if (isLoading && !assets) {
    return (
      <div className="p-6">
        <ListSkeleton />
      </div>
    )
  }

  if (isMobileViewport) {
    return (
      <MobileAssetsList
        assets={assets || []}
        isLoading={isLoading}
        onAssetSelect={onAssetSelect}
      />
    )
  }

  return (
    <div className="h-full flex flex-col">
      {/*
        * The surface said nothing about itself.
        *
        * This page opened straight onto a density toggle and a row of column
        * headers: no title, no description, no total. A reader arriving from
        * the launcher could not tell what they were looking at, and because
        * the table scrolls they could not tell how many names were in it
        * either -- the only count available was however many rows happened to
        * fit. Lists, Idea Pipeline and the portfolio surfaces all name
        * themselves and say how big they are; this one was the exception.
        *
        * Deliberately the same shape and type scale as the Lists header, so
        * the two read as one product rather than two.
        */}
      {/*
        * One line, not three.
        *
        * The title, the sentence under it and the count stood in a 70px band
        * of their own, above a 40px toolbar, above a 38px header row -- 183px
        * of chrome before the first security on a surface whose entire job is
        * to show a lot of securities at once. The title and the description
        * are now baseline-aligned on one row, so the sentence costs nothing
        * extra and disappears first when the window is narrow.
        */}
      <div className="w-full flex items-baseline justify-between gap-4 px-4 pt-2 pb-1.5">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="text-[20px] font-bold tracking-[-0.03em] leading-none text-gray-900 dark:text-gray-50 flex-none">
            Assets
          </h1>
          <p className="truncate text-[12px] text-gray-500 dark:text-gray-400 hidden sm:block">
            Every name on the platform, whether or not you hold it.
          </p>
        </div>
        {/* Suppressed while loading rather than reading "0 assets", which is
            a measurement of nothing and the one number guaranteed wrong. */}
        {/*
          * Counts what is ON SCREEN, and says so when that is not everything.
          *
          * The filtering lives inside the table, so a header counting its own
          * `assets` prop reported the whole universe and went wrong the moment
          * anyone typed: "39 assets" standing over five Healthcare rows. The
          * table now reports how many survived.
          */}
        <div className="flex items-baseline gap-3 flex-none">
        {/*
          * The UNIVERSE total, and only that.
          *
          * The screened and lensed counts belong to the surface, which
          * states them where the reader is acting on them — the criteria
          * panel's "n / N match · k insufficient data" and the pulse
          * strip. A second count up here would be a second answer to the
          * same question, and the two would disagree the moment a lens
          * narrowed the rows without changing the screen.
          *
          * Save-as-list moved down beside them for the same reason: it
          * acts on the rows the reader can see, so it lives with them.
          */}
        {!isLoadingScreen && screenUniverseCount > 0 && (
          <span className="flex-none text-[12.5px] text-gray-500 dark:text-gray-400 tabular-nums">
            <span className="font-semibold text-gray-900 dark:text-gray-100">
              {screenUniverseCount}
            </span>{' '}
            asset{screenUniverseCount === 1 ? '' : 's'}
          </span>
        )}
        </div>
      </div>
      {/*
        * ── The universe is a system-managed list ─────────────────────────
        *
        * This was a bare `AssetTableView`: a configurable spreadsheet with
        * no working modes, no investment-state lens, no expanded lenses and
        * no screening. An ordinary list had all four, so the two surfaces
        * read as different products and a reader crossing from one to the
        * other lost most of their tooling at the boundary.
        *
        * `AllAssetsSurface` renders the SAME components a list renders over
        * the SAME canonical universe. It is not a second implementation and
        * it does not create an `asset_lists` row: permissions are
        * `SYSTEM_UNIVERSE_ACCESS`, so every write verb is false.
        */}
      <div className="flex-1 min-h-0 px-4 pb-2">
        <AllAssetsSurface
          assets={surfaceAssets}
          isLoading={isLoading || isLoadingScreen}
          onAssetSelect={onAssetSelect}
          totalCount={screenUniverseCount}
          criteria={criteria}
          onCriteriaChange={setCriteria}
          matchCount={screenMatchCount}
          organizationId={currentOrgId}
          revision={revision}
          insufficientCount={screenCounts.insufficient}
        />
      </div>
    </div>
  )
}

export default AssetsListPage
