/**
 * AssetsListPage - All Assets view
 *
 * Simple page that displays all assets in the platform using AssetTableView.
 * This is the default "All Assets" list available to all users.
 */

import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { AssetTableView } from '../components/table/AssetTableView'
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
      <div className="flex-1 min-h-0">
        <AssetTableView
          assets={assets || []}
          isLoading={isLoading}
          onAssetSelect={onAssetSelect}
          extraColumns={[OPEN_COLUMN]}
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
