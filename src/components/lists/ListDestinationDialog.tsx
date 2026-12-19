/**
 * Where to copy or move the selected names.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * The selection bar offered exactly one bulk action, "Remove from List", so
 * the only thing a reader could do to five selected securities was delete
 * them. Copying to another list and moving between lists had no frontend
 * control on any surface, although both are a plain insert on
 * `asset_list_items` -- the same insert `AddToListButton` has always done for
 * a single asset from the Asset Page.
 *
 * ── Why copy and move share one dialog ───────────────────────────────────
 *
 * Because the difference between them is one sentence, and that sentence is
 * the whole point. A reader who means "also put these in Conviction Review"
 * and gets "take these out of Positions Under Review" has lost work that the
 * list does not version. So the mode is stated in the title, in the body, and
 * on the confirm button, and move -- the one that takes something away -- is
 * the one that says what it will remove, by name.
 */
import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { X, Copy, ArrowRight, Loader2, Check } from 'lucide-react'
import { clsx } from 'clsx'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { useOrganizationOptional } from '../../contexts/OrganizationContext'
import { orgScopedDestinations, isUsableDestination } from '../../lib/lists/org-scoped-destinations'

export type ListDestinationMode = 'copy' | 'move'

interface Props {
  isOpen: boolean
  mode: ListDestinationMode
  /** The list the reader is acting FROM. Excluded from the destinations. */
  sourceListId: string
  sourceListName: string
  /** `asset_list_items.id` for each selected row, paired with its asset. */
  items: Array<{ rowId: string; assetId: string; symbol: string }>
  onClose: () => void
  onDone: (summary: string) => void
}

export function ListDestinationDialog({
  isOpen, mode, sourceListId, sourceListName, items, onClose, onDone,
}: Props) {
  const { user } = useAuth()
  /*
   * The organization this operation belongs to.
   *
   * `useOrganizationOptional` is the canonical reader, the one
   * `CaptureFilePicker` and `SaveAsListButton` already use. Null when there
   * is no active organization, and the query below fails closed on that
   * rather than widening.
   */
  const currentOrgId = useOrganizationOptional()?.currentOrgId ?? null
  const qc = useQueryClient()
  const [targetId, setTargetId] = useState<string | null>(null)

  /*
   * The same two-source query `AddToListButton` uses -- lists the reader
   * owns, plus lists they collaborate on -- now restricted to the current
   * organization.
   *
   * Owning a list does not establish which organization it belongs to. Both
   * reads returned every list the reader could see in ANY organization, so
   * someone who belongs to two saw both tenants' lists offered as copy and
   * move destinations. `organization_id` is selected on both branches and
   * `orgScopedDestinations` applies one rule to the union, including the
   * personal `is_default` lists that deliberately carry no organization.
   *
   * `currentOrgId` is in the query key, so switching organization refetches
   * under a different cache identity instead of serving the previous
   * tenant's destinations.
   */
  const { data: lists, isLoading } = useQuery({
    queryKey: ['list-destinations', user?.id, currentOrgId, sourceListId],
    enabled: isOpen && !!user?.id && !!currentOrgId,
    queryFn: async () => {
      const { data: owned, error: e1 } = await supabase
        .from('asset_lists')
        .select('id, name, color, list_type, updated_at, is_default, organization_id')
        .eq('created_by', user!.id)
        .eq('organization_id', currentOrgId!)
        .order('updated_at', { ascending: false })
      if (e1) throw e1

      const { data: collabs, error: e2 } = await supabase
        .from('asset_list_collaborations')
        .select('list_id, asset_lists(id, name, color, list_type, updated_at, is_default, organization_id)')
        .eq('user_id', user!.id)
      if (e2) throw e2

      const shared = (collabs || []).map((c: any) => c.asset_lists).filter(Boolean)
      const unique = Array.from(
        new Map([...(owned || []), ...shared].map((l: any) => [l.id, l])).values(),
      )
      /*
       * Applied to the union, not just the collaboration branch. The owned
       * read is already filtered in Postgres; running the same rule over
       * everything means the collaborated rows -- which arrive through a
       * join this query cannot filter server-side -- are held to it too, and
       * one function decides what a destination is for both surfaces.
       *
       * Also drops the list the reader is standing in, which this used to do
       * on its own line.
       */
      return orgScopedDestinations(unique as any[], currentOrgId, sourceListId)
    },
  })

  /*
   * A destination chosen before the organization changed is not a
   * destination any more.
   *
   * The dialog can be open across an organization switch: the query refetches
   * under its new key, the offered rows change, and `targetId` keeps pointing
   * at a row that is no longer among them. Clearing it here makes the confirm
   * button fall back to its disabled state rather than spending a selection
   * the reader can no longer see.
   */
  useEffect(() => { setTargetId(null) }, [currentOrgId])

  const run = useMutation({
    mutationFn: async () => {
      if (!targetId) throw new Error('No destination chosen')
      /*
       * Re-ask at write time, against the destinations actually on offer.
       *
       * The effect above clears the selection when the organization changes,
       * but an effect is a render-time promise and this is the write. A
       * destination that is no longer in the scoped set -- because the
       * organization moved, or because the query refetched without it -- must
       * not be spendable through a button the reader clicked a moment
       * earlier. This is the check that makes that structural rather than
       * timing-dependent.
       */
      if (!isUsableDestination(targetId, (lists as any[]) ?? [])) {
        throw new Error('That list is not in your current organization. Choose another destination.')
      }

      /*
       * Which of these are already there.
       *
       * Without this, copying a name that the destination already holds
       * either errors on a unique constraint or silently duplicates the row,
       * depending on the index. Reading first makes "already there" a
       * reportable outcome rather than a failure.
       */
      const { data: existing, error: readErr } = await supabase
        .from('asset_list_items')
        .select('asset_id')
        .eq('list_id', targetId)
        .in('asset_id', items.map(i => i.assetId))
      if (readErr) throw readErr

      const already = new Set((existing || []).map((r: any) => r.asset_id))
      const toInsert = items.filter(i => !already.has(i.assetId))

      if (toInsert.length > 0) {
        const { error } = await supabase.from('asset_list_items').insert(
          /*
           * Cast for the same reason as SaveAsListButton: the `Database`
           * type does not satisfy supabase-js's schema constraint, so every
           * Insert resolves to `never` repo-wide. The payload is written
           * against the real `asset_list_items` Insert type.
           */
          toInsert.map(i => ({
            list_id: targetId, asset_id: i.assetId, added_by: user?.id,
          })) as never,
        )
        if (error) throw error
      }

      /*
       * The removal happens ONLY after the insert has succeeded, and only in
       * move mode. If the insert fails, nothing is removed and the reader
       * still has their names -- the failure mode of a move must never be
       * "gone from both".
       */
      let removed = 0
      if (mode === 'move') {
        const { error } = await supabase
          .from('asset_list_items')
          .delete()
          .in('id', items.map(i => i.rowId))
        if (error) throw error
        removed = items.length
      }

      return { inserted: toInsert.length, skipped: already.size, removed }
    },
    onSuccess: (r) => {
      const name = (lists as any[])?.find(l => l.id === targetId)?.name ?? 'the list'
      const parts: string[] = []
      if (r.inserted > 0) parts.push(`${r.inserted} added to ${name}`)
      if (r.skipped > 0) parts.push(`${r.skipped} already there`)
      if (r.removed > 0) parts.push(`${r.removed} removed from ${sourceListName}`)
      // Invalidate both ends: the source shrank, the destination grew.
      qc.invalidateQueries({ queryKey: ['asset-list-items'] })
      qc.invalidateQueries({ queryKey: ['list-destinations'] })
      /* The pane's per-list counts. A move changes TWO lists, and without
         this the pane kept the pre-move numbers for both. */
      qc.invalidateQueries({ queryKey: ['list-surfaces'] })
      onDone(parts.join(' · ') || 'Nothing to do')
      onClose()
    },
  })

  if (!isOpen) return null

  const isMove = mode === 'move'
  const count = items.length
  const noun = `${count} ${count === 1 ? 'security' : 'securities'}`

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md rounded-lg bg-white shadow-xl dark:bg-gray-900">
        <div className="flex items-start justify-between border-b border-gray-100 px-4 py-3 dark:border-gray-800">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
              {isMove ? `Move ${noun}` : `Copy ${noun} to another list`}
            </h2>
            {/* The sentence that separates the two operations. */}
            <p className="mt-0.5 text-[11.5px] text-gray-500 dark:text-gray-400">
              {isMove
                ? `They will be added to the list you pick and removed from "${sourceListName}".`
                : `They will be added to the list you pick and stay in "${sourceListName}".`}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="ml-3 shrink-0 rounded p-1 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-64 overflow-y-auto px-2 py-2">
          {isLoading && (
            <div className="flex items-center gap-2 px-2 py-6 text-xs text-gray-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading your lists…
            </div>
          )}
          {/*
            * Failing closed, said out loud.
            *
            * With no active organization the query never runs, so `isLoading`
            * is false and `lists` is undefined -- which would render as "you
            * have no other lists", a statement about the reader's lists that
            * is not what happened. Naming the real cause is the difference
            * between a safe refusal and an apparently empty account.
            */}
          {!currentOrgId && (
            <p className="px-2 py-6 text-center text-xs text-gray-500 dark:text-gray-400">
              No organization is selected, so there is nowhere to {isMove ? 'move' : 'copy'} these.
            </p>
          )}
          {currentOrgId && !isLoading && (!lists || lists.length === 0) && (
            /* An empty state that says WHY it is empty. */
            <p className="px-2 py-6 text-center text-xs text-gray-500 dark:text-gray-400">
              You have no other lists in this organization to {isMove ? 'move' : 'copy'} these into.
            </p>
          )}
          {(lists as any[])?.map(l => (
            <button
              key={l.id}
              onClick={() => setTargetId(l.id)}
              className={clsx(
                'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[12.5px]',
                targetId === l.id
                  ? 'bg-blue-50 text-blue-900 dark:bg-blue-900/30 dark:text-blue-100'
                  : 'text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-gray-800',
              )}
            >
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: l.color || '#9ca3af' }} />
              <span className="min-w-0 flex-1 truncate">{l.name}</span>
              {targetId === l.id && <Check className="h-3.5 w-3.5 shrink-0" />}
            </button>
          ))}
        </div>

        {run.isError && (
          <p className="px-4 pb-1 text-[11.5px] text-red-600" role="alert">
            {(run.error as Error)?.message || 'That did not work.'}
            {isMove && ' Nothing was removed.'}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-gray-100 px-4 py-3 dark:border-gray-800">
          <button onClick={onClose} className="rounded-md px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800">
            Cancel
          </button>
          <button
            onClick={() => run.mutate()}
            disabled={!targetId || run.isPending}
            className={clsx(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40',
              isMove ? 'bg-amber-600 hover:bg-amber-700' : 'bg-blue-600 hover:bg-blue-700',
            )}
          >
            {run.isPending
              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
              : isMove ? <ArrowRight className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {/* The button says the operation, not "OK". */}
            {isMove ? `Move ${count}` : `Copy ${count}`}
          </button>
        </div>
      </div>
    </div>
  )
}
