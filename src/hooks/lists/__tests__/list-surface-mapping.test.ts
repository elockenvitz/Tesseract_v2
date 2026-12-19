/**
 * The pane sees what the mapper forwards, not what the query selects.
 *
 * This file exists because a source-text test passed while the feature was
 * broken. `ListsPane.tsx` correctly said `l.content_mode === 'screen'`, and
 * a test asserting exactly that passed — but the row reaching the pane had
 * no `content_mode` at all, because the mapper inside `useListSurfaces`
 * names every field it forwards and that one was missing. An
 * `as ListSurface[]` cast on the end silenced the error.
 *
 * So these tests run the mapper on a row and read the result. The query
 * selects `*`; the mapper is the actual gate.
 */

import { describe, it, expect } from 'vitest'
import { toListSurface } from '../useListSurfaces'

/** A row shaped the way PostgREST returns it for this query. */
const row = (over: Record<string, unknown> = {}) => ({
  id: 'l-1',
  name: 'ZZ Screen Engine Check',
  description: null,
  color: null,
  is_default: false,
  list_type: 'mutual',
  content_mode: 'screen',
  organization_id: 'org-A',
  portfolio_id: null,
  created_at: '2026-12-18T00:00:00Z',
  updated_at: '2026-12-18T00:00:00Z',
  created_by: 'u-1',
  updated_by: 'u-1',
  asset_list_items: [],
  asset_list_collaborations: [],
  ...over,
})

describe('a saved screen survives the trip to the pane', () => {
  it('forwards content_mode', () => {
    expect(toListSurface(row()).content_mode).toBe('screen')
  })

  it('forwards a manual list as manual', () => {
    expect(toListSurface(row({ content_mode: 'manual' })).content_mode).toBe('manual')
  })

  it('maps an absent content_mode to null, not undefined', () => {
    // An older row predating the column. `undefined` would read as "not a
    // screen" by accident rather than by decision, and would not survive
    // JSON round-tripping in a cache.
    const mapped = toListSurface(row({ content_mode: undefined }))
    expect(mapped.content_mode).toBe(null)
    expect('content_mode' in mapped).toBe(true)
  })

  it('does not infer the mode from anything else', () => {
    // A screen with a name, a colour and zero items must still be a screen;
    // an empty manual list with the same shape must still be manual.
    const screen = toListSurface(row({ color: '#abc', asset_list_items: [] }))
    const emptyList = toListSurface(row({ content_mode: 'manual', asset_list_items: [] }))
    expect(screen.content_mode).toBe('screen')
    expect(emptyList.content_mode).toBe('manual')
    expect(screen.item_count).toBe(0)
    expect(emptyList.item_count).toBe(0)
  })
})

describe('the mapper still carries what the pane already relied on', () => {
  it('counts stored items and collects their ids', () => {
    const mapped = toListSurface(row({
      content_mode: 'manual',
      asset_list_items: [{ asset_id: 'a-1' }, { asset_id: 'a-2' }],
    }))
    expect(mapped.item_count).toBe(2)
    expect(mapped.assetIds).toEqual(['a-1', 'a-2'])
  })

  it('tolerates missing joins rather than throwing', () => {
    const mapped = toListSurface(row({
      asset_list_items: undefined,
      asset_list_collaborations: undefined,
      portfolio: undefined,
    }))
    expect(mapped.item_count).toBe(0)
    expect(mapped.assetIds).toEqual([])
    expect(mapped.collaborators).toEqual([])
    expect(mapped.portfolio).toBe(null)
  })

  it('keeps identity and ownership fields', () => {
    const mapped = toListSurface(row())
    expect(mapped.id).toBe('l-1')
    expect(mapped.name).toBe('ZZ Screen Engine Check')
    expect(mapped.list_type).toBe('mutual')
    expect(mapped.created_by).toBe('u-1')
  })
})
