/**
 * Deleting a list, in one place.
 *
 * The mutation already existed inside `AssetListManager`. It is lifted here
 * unchanged in behaviour so the Lists pane's contextual menu can reuse it
 * rather than grow a second copy — two deletes drifting apart is exactly how
 * one of them ends up missing an invalidation or a guard.
 *
 * It deletes the LIST ROW only. Memberships fall away with it through the
 * table's own cascade; the securities, their research, the holdings and every
 * investment record are untouched, because none of them are owned by a list.
 *
 * Note the second invalidation. The original invalidated `asset-lists` alone,
 * which is what the old manager dialog read. The Lists PANE reads
 * `list-surfaces`, so a delete left the deleted list sitting in the pane with
 * its old count until something unrelated refetched — the same defect class as
 * the membership counts, one level up.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'

export function useDeleteList(onDeleted?: () => void) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (listId: string) => {
      const { error } = await supabase
        .from('asset_lists')
        .delete()
        .eq('id', listId)

      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['asset-lists'] })
      /* The pane's own source. See the note above. */
      queryClient.invalidateQueries({ queryKey: ['list-surfaces'] })
      onDeleted?.()
    },
  })
}
