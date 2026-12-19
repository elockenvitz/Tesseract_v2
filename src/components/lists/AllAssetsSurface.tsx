/*
 * All Assets, as a system-managed list.
 *
 * ── Why this is not a second implementation ──────────────────────────────
 *
 * It renders the SAME components an ordinary list renders — `ListTableView`
 * for the table and its five expanded lenses, `ListViewSwitch` for
 * Monitor / Research / Decide, `ListPulseStrip` for the investment-state
 * lens, `ScreenCriteriaPanel` for screening — over the SAME canonical
 * universe `useScreenResults` reads and the SAME deterministic engine in
 * `screen-evaluation.ts`.
 *
 * What it does not do is become a list. There is no `asset_lists` row, no
 * membership table, no second security master. The universe is `assets`,
 * which is the one the rest of the product already reads.
 *
 * ── What is deliberately absent ─────────────────────────────────────────
 *
 * Permissions are `SYSTEM_UNIVERSE_ACCESS`: every write verb false. So the
 * surface shows no rename, no delete, no add-to-list row action, no
 * remove-from-list, and no per-row assignee / status / tags — those are
 * attributes of a MEMBERSHIP, and a security's presence in the universe is
 * not a membership anyone created. A reader who wants those builds a list
 * from a screen, which is what the create-list action is for.
 *
 * ── The identity ────────────────────────────────────────────────────────
 *
 * `ALL_ASSETS_SURFACE_ID` is `system:all-assets`, which cannot collide with
 * a real list id. Working context (mode, lens, filters, expansion, scroll)
 * persists under it, so the universe restores to where the reader left it
 * independently of any list.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ListTableView, ListViewSwitch } from './ListTableView'
import {
  ListPulseStrip, pulseFrom, matchesLens, type ListLens,
} from './ListPulseStrip'
import { ScreenCriteriaPanel } from './ScreenCriteriaPanel'
import { SaveAsListButton } from './SaveAsListButton'
import { ScreenAskBar } from './ScreenAskBar'
import { ListDestinationDialog } from './ListDestinationDialog'
import { Copy } from 'lucide-react'
import {
  SYSTEM_UNIVERSE_ACCESS,
  ALL_ASSETS_SURFACE_ID,
} from '../../lib/lists/list-permissions'
import type { ListView } from './listViewPresets'
import type { ScreenCriteria } from '../../lib/lists/screen-types'
import { useListRowSignals } from '../../hooks/lists/useListRowSignals'

interface AllAssetsSurfaceProps {
  /** The canonical universe, already enriched by `useScreenResults`. */
  assets: any[]
  isLoading?: boolean
  onAssetSelect?: (asset: any) => void
  /** Rendered in the header so the screen can become a list. */
  totalCount: number
  criteria: ScreenCriteria | null
  onCriteriaChange: (next: ScreenCriteria | null) => void
  /** How many of the universe could not be evaluated, for the honest count. */
  insufficientCount?: number | null
  /** Matches, from the hook that filtered `assets`. Not recomputed here. */
  matchCount?: number | null
  /** The organisation this screen belongs to, for the AI context check. */
  organizationId: string | null
  /**
   * Increments on every criteria change.
   *
   * This is what makes a late ACT AI answer detectable: a proposal is
   * prepared against a revision, and if the reader edits a threshold by
   * hand while the model is thinking, the answer arrives describing an
   * older screen and is refused rather than applied over their newer work.
   */
  revision: number
  /** Slot for the natural-language input, above the criteria. */
  nlSlot?: React.ReactNode
}

export function AllAssetsSurface({
  assets,
  isLoading,
  onAssetSelect,
  totalCount,
  criteria,
  onCriteriaChange,
  insufficientCount,
  matchCount,
  organizationId,
  revision,
  nlSlot,
}: AllAssetsSurfaceProps) {
  /*
   * Mode and lens are surface state, not list state — there is no row to
   * write them to. `ListTableView` persists the rest of the working
   * context under the surface id itself.
   */
  const [listView, setListView] = useState<ListView>('monitor')
  const [lens, setLens] = useState<ListLens>('all')

  /*
   * `assets` arrives ALREADY screened, by the same hook that produced the
   * counts. The surface must not evaluate the criteria a second time:
   * two evaluations are two chances to disagree, and the number the
   * reader is shown has to be the number the rows were chosen by.
   *
   * The lens applies after, and only ever narrows what is displayed — it
   * never touches the match count, so an attention filter cannot silently
   * shrink a screen's reported result.
   */
  const screened = assets

  const { signalFor, all: signals } = useListRowSignals(screened)
  const pulse = useMemo(() => pulseFrom(signals), [signals])

  const lensed = useMemo(
    () => (lens === 'all' ? screened : screened.filter(a => matchesLens(signalFor(a.id), lens))),
    [screened, lens, signalFor],
  )

  /*
   * Every row carries `_rowId` because `ListTableView` keys edits by it.
   * Here it is the asset's own id: there is no list-item row, and using the
   * asset id means any mutation that tried to treat it as one would look up
   * an `asset_list_items` row that does not exist rather than find somebody
   * else's.
   */
  const rows = useMemo(
    () => lensed.map(a => ({ ...a, _rowId: a.id })),
    [lensed],
  )

  const visibleIds = useMemo(() => rows.map(r => r.id as string), [rows])

  /* The universe cannot be edited, so no row is removable. */
  const canRemoveRow = useCallback(() => false, [])

  /*
   * Sending a selection to a list.
   *
   * All Assets grants no write verb over ITSELF — the reader cannot remove
   * a security from the universe, so there is no Move and no Remove. But
   * copying writes to the DESTINATION list, not to this surface, and it is
   * the whole point of selecting rows in a screen result: §24 asks for a
   * list built from the selected matches as well as from all of them.
   *
   * Without this the selection was decorative here. The reader could tick
   * five names out of a screen and had no way to act on them: "Save as
   * list" takes every visible row, which is a different thing and silently
   * so.
   *
   * The same `ListDestinationDialog` the Lists surface uses, so membership
   * insertion, duplicate handling and the honest "how many were added, how
   * many were already there" summary are one implementation, not two.
   */
  const [destination, setDestination] = useState<
    Array<{ rowId: string; assetId: string; symbol: string }> | null
  >(null)
  const [destinationResult, setDestinationResult] = useState<string | null>(null)

  useEffect(() => {
    if (!destinationResult) return
    const t = setTimeout(() => setDestinationResult(null), 4000)
    return () => clearTimeout(t)
  }, [destinationResult])

  const openDestination = useCallback((assetIds: string[]) => {
    const picked = new Set(assetIds)
    const items = assets
      .filter(a => picked.has(a.id))
      .map(a => ({
        rowId: String(a._rowId ?? a.id),
        assetId: String(a.id),
        symbol: String(a.symbol ?? ''),
      }))
    if (items.length === 0) return
    setDestination(items)
  }, [assets])

  const extraBulkActions = useMemo(() => ([
    { key: 'copy', label: 'Copy to list…', icon: <Copy className="h-3.5 w-3.5" />, onClick: openDestination },
  ]), [openDestination])

  const hasScreen = !!criteria && criteria.rules.length > 0

  return (
    <div className="flex flex-col h-full min-h-0 lists-surface">
      {/*
        * Screening leads, because on this surface it is how a reader gets
        * from 39 (or 911) names to the handful they mean to work on.
        */}
      {nlSlot}
      <ScreenAskBar
        criteria={criteria}
        onApply={onCriteriaChange}
        organizationId={organizationId}
        workspaceId={ALL_ASSETS_SURFACE_ID}
        revision={revision}
      />
      <div className="py-1.5">
        <ScreenCriteriaPanel
          criteria={criteria}
          canEdit
          matchCount={hasScreen ? matchCount ?? 0 : totalCount}
          universeCount={totalCount}
          insufficientCount={hasScreen ? insufficientCount ?? null : null}
          isLoading={!!isLoading}
          startCollapsed
          onSave={onCriteriaChange}
          /*
           * No snapshot button here: the header's "Save as list" already
           * turns what is on screen into a list, and two controls that
           * create a list from the same rows would be two answers to one
           * question.
           */
        />
      </div>

      {rows.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 py-1.5 border-t border-gray-900/[0.06] dark:border-white/[0.07]">
          {/*
            * The mode switch stays visible WITH a screen applied.
            *
            * An ordinary list hides it while screening; on this surface a
            * screen is the normal state, and hiding the switch would mean
            * All Assets never offered Monitor / Research / Decide at all.
            * The two are orthogonal: the screen chooses the securities, the
            * mode chooses which facts about them are shown.
            */}
          <ListViewSwitch view={listView} onChange={setListView} />
          <div className="min-w-0 sm:flex-1">
            <ListPulseStrip pulse={pulse} lens={lens} onLensChange={setLens} />
          </div>
          <div className="flex items-center gap-3 flex-shrink-0">
            {visibleIds.length > 0 && (
              <SaveAsListButton assetIds={visibleIds} totalCount={totalCount} />
            )}
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0">
        <ListTableView
          listId={ALL_ASSETS_SURFACE_ID}
          assets={rows}
          isLoading={isLoading}
          permissions={SYSTEM_UNIVERSE_ACCESS}
          onAssetSelect={onAssetSelect}
          view={listView}
          onViewChange={setListView}
          canRemoveRow={canRemoveRow}
          storageKey="allAssetsSurfaceColumns"
          extraBulkActions={extraBulkActions}
          fillHeight
        />
      </div>

      {destination && (
        <ListDestinationDialog
          isOpen
          mode="copy"
          /*
           * The sentinel, NOT a real `asset_lists` id. All Assets has no
           * row and must not acquire one — inventing an id so the dialog
           * has something to point at is how a system surface quietly
           * becomes an editable list (§7).
           *
           * It reaches `orgScopedDestinations` only as `excludeId`, where
           * it matches nothing and excludes nothing. That is correct: All
           * Assets is not a destination either way. Every org-scoping
           * safeguard in that module is untouched, so personal lists with
           * a null organization_id remain offered to nobody.
           */
          sourceListId={ALL_ASSETS_SURFACE_ID}
          sourceListName="All Assets"
          items={destination}
          onClose={() => setDestination(null)}
          onDone={(summary) => setDestinationResult(summary)}
        />
      )}
      {destinationResult && (
        /* What actually happened: how many were added, how many were
           already there. A screen-to-list that silently skipped
           duplicates would misreport the snapshot it claims to be. */
        <div
          role="status"
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-md bg-gray-900 px-3 py-2 text-xs font-medium text-white shadow-lg dark:bg-gray-700"
        >
          {destinationResult}
        </div>
      )}
    </div>
  )
}

export default AllAssetsSurface
