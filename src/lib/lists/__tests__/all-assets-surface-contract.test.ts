/**
 * All Assets behaves like a system-managed list, and cannot become a list.
 *
 * Behavioural, not source-text: each test calls the thing and reads what it
 * returns. The one before it in this lane passed on source text while the
 * feature was dead in the browser.
 */

import { describe, it, expect } from 'vitest'
import {
  SYSTEM_UNIVERSE_ACCESS,
  ALL_ASSETS_SURFACE_ID,
  NO_LIST_ACCESS,
} from '../list-permissions'

describe('the universe is readable and unwritable', () => {
  it('can be viewed', () => {
    expect(SYSTEM_UNIVERSE_ACCESS.canView).toBe(true)
  })

  it('grants no write verb at all', () => {
    // Enumerated rather than spot-checked: a verb added to ListPermissions
    // later and defaulted to true would otherwise slip through.
    const writeVerbs = Object.entries(SYSTEM_UNIVERSE_ACCESS)
      .filter(([k]) => k !== 'canView' && k !== 'listType')
      .filter(([, v]) => typeof v === 'boolean')
    expect(writeVerbs.length).toBeGreaterThan(8)
    for (const [name, value] of writeVerbs) {
      expect(`${name}=${value}`).toBe(`${name}=false`)
    }
  })

  it('refuses to remove any item, not merely some', () => {
    // §7: a security cannot be taken out of the universe, only out of a
    // list built from it.
    for (const item of [
      { added_by: 'u-1' },
      { added_by: null },
      {} as never,
    ]) {
      expect(SYSTEM_UNIVERSE_ACCESS.canRemoveItem(item as never)).toBe(false)
    }
  })

  it('refuses to edit any item note', () => {
    expect(SYSTEM_UNIVERSE_ACCESS.canEditItemNotes({ added_by: 'u-1' } as never)).toBe(false)
  })

  it('is not the same thing as no access', () => {
    // NO_LIST_ACCESS means "you cannot see this". The universe is visible
    // to every member; only its writes are closed.
    expect(NO_LIST_ACCESS.canView).toBe(false)
    expect(SYSTEM_UNIVERSE_ACCESS.canView).toBe(true)
  })
})

describe('the surface id cannot be mistaken for a list', () => {
  it('is not a UUID', () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    expect(uuid.test(ALL_ASSETS_SURFACE_ID)).toBe(false)
  })

  it('is namespaced, so a stray write looks up a row that cannot exist', () => {
    expect(ALL_ASSETS_SURFACE_ID).toBe('system:all-assets')
  })

  it('is stable, because working context is stored under it', () => {
    // A changing id would silently reset the reader's mode, lens, filters,
    // expansion and scroll on every release.
    expect(ALL_ASSETS_SURFACE_ID).toBe('system:all-assets')
  })
})
