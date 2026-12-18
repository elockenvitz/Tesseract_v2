/**
 * AssetsListPage - All Assets view
 *
 * Simple page that displays all assets in the platform using AssetTableView.
 * This is the default "All Assets" list available to all users.
 */

import { useMemo, useState, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { AssetTableView, type ColumnConfig } from '../components/table/AssetTableView'
import { MobileAssetsList } from '../components/mobile/MobileAssetsList'
import { useIsMobile } from '../hooks/useMediaQuery'
import { ListSkeleton } from '../components/common/LoadingSkeleton'
import { ASSET_REFERENCE_SELECT } from '../lib/assets/asset-columns'
import { useAssetPortfolioPresence } from '../hooks/useAssetPortfolioPresence'
import { SaveAsListButton } from '../components/lists/SaveAsListButton'
import {
  ALL_ASSETS_COLUMN_PRESET,
  ALL_ASSETS_COLUMN_PRESET_VERSION,
  PORTFOLIO_COLUMNS,
  compareByWeight,
  compareByBooks,
} from '../lib/assets/all-assets-columns'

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
  const [visible, setVisible] = useState<number | null>(null)
  /* Which rows survived the table's filters, so the screen can become a list. */
  const [visibleIds, setVisibleIds] = useState<string[]>([])
  const handleVisibleAssetsChange = useCallback((ids: string[]) => setVisibleIds(ids), [])
  /* Stable identity, or the effect that calls it re-fires every render. */
  const handleVisibleCountChange = useCallback((n: number) => setVisible(n), [])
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
  const assetIds = useMemo(
    () =>
      (assets || [])
        .map((a: { id?: string | null }) => a?.id)
        .filter((id): id is string => typeof id === 'string' && id !== ''),
    [assets],
  )
  const { presence, isLoading: presenceLoading } = useAssetPortfolioPresence(assetIds)

  const extraColumns = useMemo(
    () => [...PORTFOLIO_COLUMNS, OPEN_COLUMN] as ColumnConfig[],
    [],
  )

  /* Must be referentially stable: the filtered list memoises on it. */
  const comparators = useMemo(() => ({
    weight: compareByWeight(presence),
    held: compareByBooks(presence),
  }), [presence])

  /*
   * The two portfolio cells.
   *
   * While the holdings read is in flight both render NOTHING rather than a
   * dash. An absent entry means "not held", and an unarrived answer also
   * produces absent entries -- so a dash before the read lands would tell a PM
   * the firm owns none of the names it owns. An empty cell is honestly
   * uninformative; a dash is a false statement about the book.
   */
  const renderExtraCell = useMemo(() => (columnId: string, asset: any) => {
    if (columnId !== 'held' && columnId !== 'weight') return null
    if (presenceLoading) return null

    const entry = presence.get(String(asset?.id ?? ''))

    if (columnId === 'held') {
      if (!entry) {
        return (
          <span
            className="text-gray-300 dark:text-gray-600 tabular-nums"
            title="Not held in any of this organization's books"
            aria-label="Not held"
          >
            &ndash;
          </span>
        )
      }
      const label = entry.bookCount === 1
        ? entry.books[0].portfolioName
        : `${entry.bookCount} books: ${entry.books.map(b => b.portfolioName).join(', ')}`
      return (
        <span
          className="inline-flex items-center justify-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
          title={`Held in ${label}`}
        >
          {entry.bookCount > 1 ? entry.bookCount : 'Yes'}
        </span>
      )
    }

    // weight
    if (!entry) {
      return <span className="text-gray-300 dark:text-gray-600 tabular-nums">&ndash;</span>
    }
    /*
     * The LARGEST single-book weight, never a sum across books: two books'
     * weights have different denominators. The tooltip names each book and
     * its own weight, so a multi-book figure is attributable rather than
     * merely plausible.
     */
    const detail = entry.books
      .map(b => `${b.portfolioName}: ${b.weightPct.toFixed(2)}%`)
      .join(' | ')
    return (
      <span
        className="tabular-nums text-gray-900 dark:text-gray-100"
        title={entry.bookCount > 1 ? `Largest of ${entry.bookCount} books. ${detail}` : detail}
      >
        {entry.topWeightPct.toFixed(1)}%
        {entry.bookCount > 1 && (
          <span className="text-gray-400 ml-0.5" aria-hidden="true">*</span>
        )}
      </span>
    )
  }, [presence, presenceLoading])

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

  const total = assets?.length ?? 0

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
        {/* The screen is only useful if it can become something. */}
        {!isLoading && visibleIds.length > 0 && (
          <SaveAsListButton assetIds={visibleIds} totalCount={total} />
        )}
        {!isLoading && total > 0 && (
          <span className="flex-none text-[12.5px] text-gray-500 dark:text-gray-400 tabular-nums">
            <span className="font-semibold text-gray-900 dark:text-gray-100">
              {visible ?? total}
            </span>
            {visible !== null && visible !== total && (
              <span className="text-gray-400 dark:text-gray-500"> of {total}</span>
            )}{' '}
            asset{(visible ?? total) === 1 ? '' : 's'}
          </span>
        )}
        </div>
      </div>
      <div className="flex-1 min-h-0">
        <AssetTableView
          assets={assets || []}
          isLoading={isLoading}
          onVisibleCountChange={handleVisibleCountChange}
          onVisibleAssetsChange={handleVisibleAssetsChange}
          /* All Assets has no other filter, so the toolbar carries it. */
          showFilterControl
          onAssetSelect={onAssetSelect}
          extraColumns={extraColumns}
          renderExtraCell={renderExtraCell}
          extraSortComparators={comparators}
          columnPreset={ALL_ASSETS_COLUMN_PRESET}
          columnPresetVersion={ALL_ASSETS_COLUMN_PRESET_VERSION}
          /* The positions first, largest first.
             Was `updated_at` desc, which read "19h ago" on every row because
             the universe was bulk-loaded -- the most prominent ordering on the
             surface conveyed nothing. */
          initialSortBy="weight"
          initialSortOrder="desc"
          renderRowActions={(asset) => (
            <button
              type="button"
              /* stopPropagation, or this also opens the inline workspace: the
                 row's own click handler is on an ancestor. Both would fire and
                 the reader would land on the page with a panel open behind it. */
              onClick={(e) => { e.stopPropagation(); openAssetPage(asset) }}
              className="p-1 rounded text-gray-400 hover:text-gray-900 hover:bg-gray-100 dark:hover:text-gray-100 dark:hover:bg-gray-700 transition-colors"
              /* Named for what it opens, not "Open": a reader with a screen
                 reader hears this next to a ticker and needs to know it is a
                 different destination from clicking the ticker itself. */
              title={`Open the ${asset.symbol} asset page`}
              aria-label={`Open the ${asset.symbol} asset page`}
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
          storageKey="allAssetsTableColumns"
          fillHeight
        />
      </div>
    </div>
  )
}

export default AssetsListPage
