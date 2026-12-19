/**
 * Organization scoping on the list paths — behaviour, not spelling.
 *
 * ── Why this file exists ──────────────────────────────────────────────────
 *
 * The static scanner answers "does this query mention organization_id in a
 * filtering position". That is a useful smoke alarm and it is NOT evidence of
 * tenant isolation: it inspects source text, never a result set, and it cannot
 * see the database at all. A green scanner proves a convention was followed.
 *
 * Two layers are therefore kept apart, and neither is allowed to stand in for
 * the other:
 *
 *   * The DATABASE boundary is proved in supabase/tests/, by real policies
 *     evaluated by real PostgreSQL against real identities.
 *   * The CLIENT behaviour is proved here: that the destination picker fails
 *     closed without an organization, that a stale organization cannot
 *     authorize a write, and that the scanner itself can tell selecting a
 *     column from filtering on it.
 *
 * Every test below is written so that removing the safeguard makes it fail.
 */

import { describe, it, expect } from 'vitest'
import { scanFile } from '../org-scope-scan.mjs'
import {
  orgScopedDestinations, isUsableDestination,
} from '../../lists/org-scoped-destinations'

// ───────────────────────────────────────────────────────────────────────────
// The scanner can tell selection from filtering
// ───────────────────────────────────────────────────────────────────────────

describe('selecting organization_id is not scoping by it', () => {
  it('flags a query that only SELECTS the column', () => {
    const src = [
      "const { data } = await supabase",
      "  .from('asset_lists')",
      "  .select('id, name, organization_id')",
      "  .order('name')",
    ].join('\n')
    expect(scanFile('x.ts', src)).toHaveLength(1)
  })

  it('accepts the same query once it actually filters', () => {
    const src = [
      "const { data } = await supabase",
      "  .from('asset_lists')",
      "  .select('id, name, organization_id')",
      "  .eq('organization_id', orgId)",
      "  .order('name')",
    ].join('\n')
    expect(scanFile('x.ts', src)).toHaveLength(0)
  })

  it('accepts .in, .match and a filter built above the call', () => {
    const forms = [
      "  .in('organization_id', orgIds)",
      "  .match({ organization_id: orgId })",
      "  .or(`organization_id.eq.${orgId}`)",
    ]
    for (const f of forms) {
      const src = ["supabase", "  .from('asset_lists')", "  .select('id, organization_id')", f].join('\n')
      expect(scanFile('x.ts', src), f).toHaveLength(0)
    }
  })

  it('is not fooled by the column name inside a double-quoted select either', () => {
    const src = [
      "supabase",
      "  .from('asset_lists')",
      '  .select("id, organization_id")',
    ].join('\n')
    expect(scanFile('x.ts', src)).toHaveLength(1)
  })

  it('still flags a query that mentions it nowhere', () => {
    const src = ["supabase", "  .from('asset_lists')", "  .select('id, name')"].join('\n')
    expect(scanFile('x.ts', src)).toHaveLength(1)
  })

  it('still honours an id lookup and an explicit exemption', () => {
    const byId = ["supabase", "  .from('asset_lists')", "  .select('*')", "  .eq('id', listId)"].join('\n')
    expect(scanFile('x.ts', byId)).toHaveLength(0)

    const exempt = [
      "// org-scope-exempt: global reference data",
      "supabase",
      "  .from('asset_lists')",
      "  .select('id')",
    ].join('\n')
    expect(scanFile('x.ts', exempt)).toHaveLength(0)
  })
})

// ───────────────────────────────────────────────────────────────────────────
// Missing organization context fails closed
// ───────────────────────────────────────────────────────────────────────────

const LIST_A = { id: 'l-a', organization_id: 'org-a', name: 'A' }
const LIST_B = { id: 'l-b', organization_id: 'org-b', name: 'B' }
const PERSONAL = { id: 'l-p', organization_id: null, name: 'Personal' }

describe('no organization means no destinations, never all of them', () => {
  it('returns nothing when the organization is null', () => {
    expect(orgScopedDestinations([LIST_A, LIST_B], null)).toEqual([])
  })

  it('returns nothing when it is undefined or empty', () => {
    expect(orgScopedDestinations([LIST_A], undefined)).toEqual([])
    expect(orgScopedDestinations([LIST_A], '')).toEqual([])
  })

  it('offers only the current organization’s lists', () => {
    expect(orgScopedDestinations([LIST_A, LIST_B], 'org-a').map(l => l.id)).toEqual(['l-a'])
  })

  it('never offers a personal (null-organization) list as a destination', () => {
    // A write into a null-organization list has no tenant to attribute it to.
    expect(orgScopedDestinations([LIST_A, PERSONAL], 'org-a').map(l => l.id)).toEqual(['l-a'])
  })

  it('excludes the source list so a copy cannot target itself', () => {
    expect(orgScopedDestinations([LIST_A, { ...LIST_A, id: 'l-a2' }], 'org-a', 'l-a').map(l => l.id))
      .toEqual(['l-a2'])
  })
})

// ───────────────────────────────────────────────────────────────────────────
// A stale organization cannot authorize a write
// ───────────────────────────────────────────────────────────────────────────

describe('a destination chosen under one organization cannot be spent under another', () => {
  it('rejects a target that is no longer in the scoped set', () => {
    // The reader picks a list in org A, then switches to org B while the
    // dialog is open. The id is still in component state; the scoped set is
    // not. Re-asking at mutation time is what stops the write.
    const scopedAfterSwitch = orgScopedDestinations([LIST_A, LIST_B], 'org-b')
    expect(isUsableDestination('l-a', scopedAfterSwitch)).toBe(false)
  })

  it('accepts a target that is still in the scoped set', () => {
    expect(isUsableDestination('l-a', orgScopedDestinations([LIST_A, LIST_B], 'org-a'))).toBe(true)
  })

  it('rejects null, undefined and an unknown id', () => {
    const scoped = orgScopedDestinations([LIST_A], 'org-a')
    expect(isUsableDestination(null, scoped)).toBe(false)
    expect(isUsableDestination(undefined, scoped)).toBe(false)
    expect(isUsableDestination('nope', scoped)).toBe(false)
  })

  it('rejects everything when the organization went away entirely', () => {
    expect(isUsableDestination('l-a', orgScopedDestinations([LIST_A], null))).toBe(false)
  })
})

// ───────────────────────────────────────────────────────────────────────────
// The new surfaces introduce no unscoped access
// ───────────────────────────────────────────────────────────────────────────

describe('saved screens and screen-to-list add no unscoped query', () => {
  it('a saved-screen read is scoped like any other list read', () => {
    const src = [
      "supabase",
      "  .from('asset_lists')",
      "  .select('id, name, content_mode, screen_criteria, organization_id')",
      "  .eq('content_mode', 'screen')",
    ].join('\n')
    // content_mode alone is not a tenant. Without an organization filter this
    // reads every firm's saved screens.
    expect(scanFile('x.ts', src)).toHaveLength(1)
  })

  it('and passes once the organization filter is there', () => {
    const src = [
      "supabase",
      "  .from('asset_lists')",
      "  .select('id, name, content_mode, screen_criteria, organization_id')",
      "  .eq('content_mode', 'screen')",
      "  .eq('organization_id', currentOrgId)",
    ].join('\n')
    expect(scanFile('x.ts', src)).toHaveLength(0)
  })
})
