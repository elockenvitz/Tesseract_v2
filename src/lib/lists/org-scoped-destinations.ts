/**
 * Which lists may receive securities from an organization-scoped operation.
 *
 * ── The defect this closes ───────────────────────────────────────────────
 *
 * `ListDestinationDialog` and `AddToListButton` both asked the same two
 * questions -- lists I created, plus lists I collaborate on -- and neither
 * mentioned an organization. Owning a list does not establish that the list
 * belongs to the organization the reader is currently working in. A user who
 * belongs to two organizations saw both organizations' lists in the copy,
 * move and add-to-list pickers, and could carry names from one tenant's list
 * into the other's without anything objecting.
 *
 * ── What "destination" means here ────────────────────────────────────────
 *
 * Narrower than "a list I can see". A reader can legitimately SEE a list
 * this function excludes; what they cannot do is make it the target of an
 * organization-scoped copy, move or add. The read surfaces are unchanged.
 *
 * ── Personal lists are a real concept, and are still excluded ────────────
 *
 * `20260603160000_asset_lists_organization_id.sql` says it outright: the two
 * system-seeded rows every user gets on signup -- `is_default = true`,
 * "Investment Ideas" and "Work in Process" -- are deliberately user-level and
 * stay `organization_id = NULL` so they follow the user across organizations.
 * That is a supported product concept and nothing here deletes, migrates or
 * backfills it.
 *
 * But a list that follows the user across organizations is precisely the
 * wrong destination for an organization-scoped operation: copying Org A's
 * names into it and then switching to Org B is the leak, spelled with a
 * supported feature. So personal lists keep working on their own surfaces
 * and are not offered here.
 *
 * A null organization that is NOT `is_default` is the migration's
 * "pre-migration non-default rows stay NULL ... we can't reconstruct the
 * origin" case. Ambiguous, so excluded for the same reason and preserved
 * untouched. Staging holds zero of these; all ten null-organization rows are
 * the seeded personal pair.
 *
 * ── Fail closed ──────────────────────────────────────────────────────────
 *
 * No active organization means no organization-scoped destination exists,
 * which is an empty list -- never "then show everything". That is the one
 * branch where a permissive default would reopen the whole defect, so it is
 * stated first and tested on its own.
 *
 * ── This is not tenant isolation ─────────────────────────────────────────
 *
 * It is a correct frontend control over a surface with NO database-level
 * tenant enforcement behind it. Every policy on `asset_lists`,
 * `asset_list_items` and `asset_list_collaborations` is scoped by
 * `created_by = auth.uid()` or a collaboration row; not one mentions
 * `organization_id`. A caller holding a session token can still write across
 * organizations directly. See the release-blocker note raised alongside this
 * change.
 */

/** The shape every destination surface already selects. */
export interface DestinationListLike {
  id: string
  name?: string | null
  is_default?: boolean | null
  organization_id?: string | null
}

/**
 * Keep only the lists that belong to `currentOrgId`.
 *
 * @param lists        candidates, from any mix of owned and collaborated reads
 * @param currentOrgId the active organization, or null when there is none
 * @param excludeId    a list to drop regardless — the one being acted FROM
 */
export function orgScopedDestinations<T extends DestinationListLike>(
  lists: readonly T[] | null | undefined,
  currentOrgId: string | null | undefined,
  excludeId?: string | null,
): T[] {
  // Fail closed. Not a guard against a missing array — a guard against the
  // idea that "no organization" could ever mean "every organization".
  if (!currentOrgId) return []
  if (!lists) return []

  return lists.filter(l => {
    if (!l) return false
    if (excludeId && l.id === excludeId) return false
    // A null organization is either a personal list or an unreconstructable
    // legacy row. Both are preserved; neither is a destination.
    if (l.organization_id == null) return false
    return l.organization_id === currentOrgId
  })
}

/**
 * Is this id still a legal destination, given what the picker now holds?
 *
 * The selection lives in component state and the list it was chosen from is
 * refetched when the organization changes. Without this check, switching
 * organization with the dialog open leaves a target id pointing at a list
 * that is no longer offered, and the confirm button would still spend it.
 * Re-asked at mutation time, against the already-scoped set, so stale UI
 * state cannot reach the write.
 */
export function isUsableDestination(
  targetId: string | null | undefined,
  scoped: readonly DestinationListLike[],
): boolean {
  if (!targetId) return false
  return scoped.some(l => l.id === targetId)
}
