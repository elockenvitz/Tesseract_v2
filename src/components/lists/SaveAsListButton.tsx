/**
 * Turn the rows currently on screen into a list.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * All Assets could narrow 39 names to five -- by search, by sector, by
 * priority, by coverage -- and then do nothing with the result. The screen
 * was a view that evaporated on reload. Every ingredient already existed:
 * `asset_lists` and `asset_list_items` take the same two inserts
 * `AddToListButton` performs for a single asset, and `AssetTableView` already
 * computes the filtered set. The only missing piece was a control.
 *
 * It saves WHAT IS ON SCREEN, not the filter definition. That is the honest
 * version of this feature with the tables that exist: `asset_lists` stores no
 * criteria, so a "live screen" would be a promise the schema cannot keep. A
 * saved set is a real thing the reader can reopen, share and edit; a saved
 * query that silently stopped re-running would not be.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ListPlus, Loader2, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'

/*
 * Why these two inserts are cast.
 *
 * `src/types/database.ts` DOES describe `asset_lists` and `asset_list_items`
 * correctly -- Row, Insert and Update are all there and all accurate. But the
 * `Database` interface does not satisfy supabase-js's `GenericSchema`
 * constraint, so the client's generic degrades and EVERY table's Insert type
 * resolves to `never`. `AddToListButton` carries the same eight errors for
 * the same reason, as does most of the write path.
 *
 * That is a repo-wide defect with its own entry in the backlog, not something
 * to fix from inside a feature. The payloads below are written against the
 * real `Insert` types and checked by eye against them; the cast admits that
 * the generic is broken rather than claiming the payload is unknown.
 *
 * When the `Database` type is repaired, delete these two casts FIRST -- they
 * are the only thing hiding whether these payloads are right.
 */
type ListInsert = { name: string; created_by?: string; list_type?: string; description?: string; organization_id?: string | null }
type ItemInsert = { list_id: string; asset_id: string; added_by?: string }
import { useAuth } from '../../hooks/useAuth'
import { useOrganizationOptional } from '../../contexts/OrganizationContext'

interface Props {
  /** Ids surviving the table's current search, filters and tab. */
  assetIds: string[]
  /** How many exist unfiltered, so the dialog can say what is being kept. */
  totalCount: number
  className?: string
}

export function SaveAsListButton({ assetIds, totalCount, className }: Props) {
  const { user } = useAuth()
  /*
   * The tenant this list belongs to, stamped at write time.
   *
   * `CaptureFilePicker` already does this and says why: the org-scope guard
   * reads the CALL SITE, not the schema, and it is right to -- a reader of
   * the insert below should be able to see which tenant the row lands in
   * without going to find a trigger. This insert had no `organization_id` at
   * all, so a list saved from All Assets was born with no owning org, which
   * is the one thing CLAUDE.md's tenant rule says must never be derived
   * later.
   */
  const currentOrgId = useOrganizationOptional()?.currentOrgId ?? null
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [done, setDone] = useState<string | null>(null)

  const create = useMutation({
    mutationFn: async () => {
      const trimmed = name.trim()
      if (!trimmed) throw new Error('Give the list a name')
      if (assetIds.length === 0) throw new Error('No securities on screen to save')

      const { data: list, error } = await supabase
        .from('asset_lists')
        .insert({
          name: trimmed,
          created_by: user?.id,
          list_type: 'mutual',
          organization_id: currentOrgId,
          description: `Saved from Assets — ${assetIds.length} of ${totalCount} securities.`,
        } satisfies ListInsert as never)
        .select('id, name')
        .single()
      if (error) throw error

      const listRow = list as { id: string; name: string }
      const { error: itemsError } = await supabase.from('asset_list_items').insert(
        assetIds.map(id => ({
          list_id: listRow.id, asset_id: id, added_by: user?.id,
        } satisfies ItemInsert)) as never,
      )
      /*
       * The list exists but is empty if this fails. Say so rather than
       * reporting success -- a list that silently lost its contents is worse
       * than a visible error, because the reader would not go back and check.
       */
      if (itemsError) throw new Error(`"${listRow.name}" was created but the securities could not be added: ${itemsError.message}`)

      return { name: listRow.name, count: assetIds.length }
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['asset-lists'] })
      qc.invalidateQueries({ queryKey: ['list-destinations'] })
      setDone(`"${r.name}" created with ${r.count} ${r.count === 1 ? 'security' : 'securities'}`)
      setOpen(false)
      setName('')
      setTimeout(() => setDone(null), 4000)
    },
  })

  const isFiltered = assetIds.length !== totalCount

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        disabled={assetIds.length === 0}
        title={
          isFiltered
            ? `Save these ${assetIds.length} securities as a new list`
            : 'Save all securities on screen as a new list'
        }
        className={className ?? 'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-gray-600 hover:bg-gray-100 disabled:opacity-40 dark:text-gray-300 dark:hover:bg-gray-800'}
      >
        <ListPlus className="h-3.5 w-3.5" />
        Save as list
        {/* The count is the point: it tells the reader the screen is what
            gets saved, before they open anything. */}
        {isFiltered && <span className="tabular-nums opacity-70">({assetIds.length})</span>}
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-lg bg-white shadow-xl dark:bg-gray-900">
            <div className="flex items-start justify-between border-b border-gray-100 px-4 py-3 dark:border-gray-800">
              <div>
                <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Save as list</h2>
                <p className="mt-0.5 text-[11.5px] text-gray-500 dark:text-gray-400">
                  {assetIds.length} {assetIds.length === 1 ? 'security' : 'securities'}
                  {isFiltered ? ` of ${totalCount}, as currently filtered.` : ' currently on screen.'}
                </p>
              </div>
              <button onClick={() => setOpen(false)} aria-label="Close" className="rounded p-1 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="px-4 py-3">
              <label htmlFor="save-as-list-name" className="block text-[11px] font-medium text-gray-600 dark:text-gray-300">
                List name
              </label>
              <input
                id="save-as-list-name"
                autoFocus
                value={name}
                onChange={e => setName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && name.trim()) create.mutate() }}
                placeholder="e.g. Healthcare — needs a case"
                className="mt-1 w-full rounded-md border border-gray-200 px-2.5 py-1.5 text-[12.5px] focus:border-blue-500 focus:outline-none dark:border-gray-700 dark:bg-gray-800 dark:text-white"
              />
              {create.isError && (
                <p role="alert" className="mt-2 text-[11.5px] text-red-600">
                  {(create.error as Error).message}
                </p>
              )}
              {/* Said plainly, because the alternative promise -- a filter that
                  keeps re-running -- is the one readers will assume. */}
              <p className="mt-2 text-[11px] text-gray-400 dark:text-gray-500">
                This saves the securities, not the filter. Adding a name to the
                universe later will not add it to this list.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-gray-100 px-4 py-3 dark:border-gray-800">
              <button onClick={() => setOpen(false)} className="rounded-md px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800">
                Cancel
              </button>
              <button
                onClick={() => create.mutate()}
                disabled={!name.trim() || create.isPending}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
              >
                {create.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ListPlus className="h-3.5 w-3.5" />}
                Create list
              </button>
            </div>
          </div>
        </div>
      )}

      {done && (
        <div role="status" className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-md bg-gray-900 px-3 py-2 text-xs font-medium text-white shadow-lg dark:bg-gray-700">
          {done}
        </div>
      )}
    </>
  )
}
