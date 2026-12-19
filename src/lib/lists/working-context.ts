/**
 * working-context — where the reader was in a list, across a short walk away.
 *
 * Opening a security's Asset Page unmounts the list tab, and the expanded row
 * lives in `AssetTableView`'s local state, so the return trip used to land on
 * a closed table with no memory of what was being read. The reader then had to
 * find the row and reopen the lens by hand, every time, on what is the most
 * ordinary round trip the surface has.
 *
 * ── Why sessionStorage, and why not a store ──────────────────────────────
 *
 * This is "where you were a moment ago", not a preference. Returning to Lists
 * next week on a closed table is correct behaviour; returning thirty seconds
 * later and having to start again is not. sessionStorage draws exactly that
 * line and the browser maintains it.
 *
 * Keyed per list, because a row id means nothing outside the list holding it.
 *
 * Nothing is written into tab data and no global store is introduced: tab
 * identity, grouping and routing are untouched. One key the workspace writes
 * and reads itself, the same shape the saved column layout already uses one
 * level down.
 *
 * Every function here is total: a disabled, full or corrupted store yields
 * "no context" rather than an exception, because a broken table is a far
 * worse outcome than a forgotten row.
 */

import type { ListRowMode } from '../../components/lists/listRowModes'

export interface ListWorkingContext {
  /** The security whose row was open. */
  assetId: string
  /** The field it was opened from, which is what the lens is derived from. */
  columnId?: string
  /** The lens being read, where the reader had chosen one. */
  mode?: ListRowMode
}

export function workingContextKey(listId: string): string {
  return `lists:working-context:${listId}`
}

export function readWorkingContext(listId: string): ListWorkingContext | null {
  try {
    const raw = sessionStorage.getItem(workingContextKey(listId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as ListWorkingContext
    /* An entry without a security cannot restore anything, so it is not a
       context -- it is a corrupt key, and the caller should see nothing. */
    return parsed && typeof parsed.assetId === 'string' && parsed.assetId
      ? parsed
      : null
  } catch {
    return null
  }
}

/**
 * Records the open row, or clears the key when `next` is null.
 *
 * The clear matters as much as the write: a reader who deliberately shuts a
 * row must not find it open again when they come back. Restoring a row the
 * reader closed on purpose is a worse bug than never restoring one at all.
 */
export function writeWorkingContext(
  listId: string,
  next: ListWorkingContext | null,
): void {
  try {
    if (!next?.assetId) sessionStorage.removeItem(workingContextKey(listId))
    else sessionStorage.setItem(workingContextKey(listId), JSON.stringify(next))
  } catch {
    /* A disabled or full store is not worth a broken table. */
  }
}
