/**
 * What may receive securities from an organization-scoped operation.
 *
 * ── The defect ───────────────────────────────────────────────────────────
 *
 * `ListDestinationDialog` and `AddToListButton` both asked "lists I created,
 * plus lists I collaborate on" and neither mentioned an organization. Owning
 * a list does not establish which tenant it belongs to, so a user in two
 * organizations was offered both organizations' lists as copy, move and
 * add-to-list destinations.
 *
 * ── What these tests are NOT ─────────────────────────────────────────────
 *
 * They do not demonstrate tenant isolation. Every RLS policy on
 * `asset_lists`, `asset_list_items` and `asset_list_collaborations` is scoped
 * by `created_by = auth.uid()` or a collaboration row, and not one of them
 * mentions `organization_id`. This is a frontend control, tested as one.
 */
import { describe, it, expect } from 'vitest'
import { orgScopedDestinations, isUsableDestination } from '../org-scoped-destinations'

const ORG_A = 'org-a'
const ORG_B = 'org-b'

const list = (over: Partial<{ id: string; name: string; is_default: boolean | null; organization_id: string | null }>) => ({
  id: 'l1', name: 'Conviction Review', is_default: false, organization_id: ORG_A, ...over,
})

const mine = list({ id: 'mine', name: 'Positions Under Review', organization_id: ORG_A })
const theirs = list({ id: 'theirs', name: 'Other Firm Watchlist', organization_id: ORG_B })
/* The seeded personal pair. `20260603160000_asset_lists_organization_id.sql`
   keeps these organization_id NULL on purpose so they follow the user. */
const personal = list({ id: 'personal', name: 'Investment Ideas', is_default: true, organization_id: null })
/* The migration's "pre-migration non-default rows stay NULL ... we can't
   reconstruct the origin" case: ambiguous, never a destination. */
const legacy = list({ id: 'legacy', name: 'Old Screen', is_default: false, organization_id: null })

describe('a destination belongs to the organization the reader is in', () => {
  it('offers a list in the current organization', () => {
    expect(orgScopedDestinations([mine], ORG_A).map(l => l.id)).toEqual(['mine'])
  })

  it('does NOT offer a list belonging to another organization', () => {
    const out = orgScopedDestinations([mine, theirs], ORG_A)
    expect(out.map(l => l.id)).toEqual(['mine'])
    expect(out.find(l => l.id === 'theirs')).toBeUndefined()
  })

  it('does NOT offer a personal list that carries no organization', () => {
    // Preserved as a feature, excluded as a destination: copying Org A's
    // names into a list that follows the user to Org B is the leak.
    expect(orgScopedDestinations([mine, personal], ORG_A).map(l => l.id)).toEqual(['mine'])
  })

  it('does NOT offer an ambiguous legacy list that carries no organization', () => {
    expect(orgScopedDestinations([mine, legacy], ORG_A).map(l => l.id)).toEqual(['mine'])
  })

  it('still drops the list the reader is acting FROM', () => {
    expect(orgScopedDestinations([mine, list({ id: 'source' })], ORG_A, 'source').map(l => l.id))
      .toEqual(['mine'])
  })

  it('keeps an authorized collaboration inside the same organization', () => {
    // A list someone else created, shared with this reader, in this org.
    const shared = list({ id: 'shared', name: "Colleague's Screen", organization_id: ORG_A })
    expect(orgScopedDestinations([shared], ORG_A).map(l => l.id)).toEqual(['shared'])
  })

  it('drops a collaboration that reaches into another organization', () => {
    // The sharpest case: an authorized collaboration row is NOT authority to
    // write across a tenant boundary. The DB grants this read; the
    // destination rule refuses it anyway.
    const crossOrgShare = list({ id: 'cross', name: 'Shared From Org B', organization_id: ORG_B })
    expect(orgScopedDestinations([mine, crossOrgShare], ORG_A).map(l => l.id)).toEqual(['mine'])
  })
})

describe('missing organization context fails closed', () => {
  it('offers nothing when there is no active organization', () => {
    // The branch where a permissive default reopens the entire defect.
    expect(orgScopedDestinations([mine, theirs, personal], null)).toEqual([])
  })

  it('offers nothing when the organization is undefined rather than null', () => {
    expect(orgScopedDestinations([mine], undefined)).toEqual([])
  })

  it('offers nothing when the organization is an empty string', () => {
    expect(orgScopedDestinations([mine], '')).toEqual([])
  })

  /*
   * The test that makes the explicit guard non-vacuous.
   *
   * The three above pass with the `if (!currentOrgId) return []` line
   * DELETED, because the per-row `organization_id === currentOrgId`
   * comparison already rejects a real org id against a falsy one. They prove
   * the outcome, not the control -- exactly the decoration CLAUDE.md's gate
   * rule warns about, and they were written that way first.
   *
   * This one bites. An unresolved organization context arriving as '' and a
   * row whose `organization_id` is also '' match each other under `===`, so
   * without the guard the row is offered as a destination with no
   * organization established at all. With it, nothing is.
   */
  it('refuses a row whose organization matches an unresolved empty context', () => {
    const emptyOrgRow = list({ id: 'empty-org', organization_id: '' })
    expect(orgScopedDestinations([emptyOrgRow], '')).toEqual([])
  })
})

describe('switching organization cannot leave a stale destination', () => {
  const all = [mine, theirs]

  it('offers a different set after the switch', () => {
    expect(orgScopedDestinations(all, ORG_A).map(l => l.id)).toEqual(['mine'])
    expect(orgScopedDestinations(all, ORG_B).map(l => l.id)).toEqual(['theirs'])
  })

  it('refuses a selection made before the switch', () => {
    const before = orgScopedDestinations(all, ORG_A)
    const chosen = before[0].id // 'mine', legal in Org A
    const after = orgScopedDestinations(all, ORG_B)
    expect(isUsableDestination(chosen, before)).toBe(true)
    expect(isUsableDestination(chosen, after)).toBe(false)
  })

  it('refuses any selection at all once the organization is gone', () => {
    const before = orgScopedDestinations(all, ORG_A)
    expect(isUsableDestination(before[0].id, orgScopedDestinations(all, null))).toBe(false)
  })
})

describe('a stale selection cannot be spent', () => {
  it('rejects an id that is not among the offered destinations', () => {
    expect(isUsableDestination('theirs', orgScopedDestinations([mine, theirs], ORG_A))).toBe(false)
  })

  it('rejects a personal list id typed in from an earlier render', () => {
    expect(isUsableDestination('personal', orgScopedDestinations([mine, personal], ORG_A))).toBe(false)
  })

  it('rejects nothing chosen', () => {
    expect(isUsableDestination(null, [mine])).toBe(false)
    expect(isUsableDestination('', [mine])).toBe(false)
  })

  it('accepts an id that is still on offer', () => {
    expect(isUsableDestination('mine', orgScopedDestinations([mine, theirs], ORG_A))).toBe(true)
  })
})
