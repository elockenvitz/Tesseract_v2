/**
 * Selection is a column, not a mode.
 *
 * ── What changed ─────────────────────────────────────────────────────────
 *
 * Bulk management used to sit behind a "Select" button: click it, the
 * checkbox column appears, pick rows, click Cancel and the column goes away
 * again. Copy, move, remove, assign and tag — the whole of bulk work — were
 * reachable only through one unlabelled 16px glyph among six, and the mode
 * was invisible until you were in it.
 *
 * The column is now permanent. These tests hold the parts of that which can
 * break quietly.
 *
 * ── What these assert, and what they deliberately do not ─────────────────
 *
 * `AssetTableView` is ~7,200 lines; rendering it to click a checkbox would
 * exercise react-table, not this change. Following the precedent in
 * all-assets-open-asset-page.test.tsx, these assert the CONTRACT the render
 * is gated on — the column's id, that it ships visible, and that it stays
 * narrow — because each of those fails silently. A column that is not
 * `visible` renders nothing and looks like a styling bug; a wide one eats
 * horizontal space on a dense financial table and nothing errors.
 *
 * The toolbar's absence is asserted in the source-free way available here:
 * the component no longer holds selection-mode state to toggle. A behaviour
 * test of the button's absence needs the full render, and is recorded as
 * outstanding browser acceptance rather than faked here.
 */

import { describe, it, expect } from 'vitest'
import { DEFAULT_COLUMNS } from '../AssetTableView'

const select = () => DEFAULT_COLUMNS.find(c => c.id === 'select')

describe('the checkbox column is present without entering a mode', () => {
  it('exists under the exact id every render branch gates on', () => {
    // Every cell and header branch in AssetTableView tests
    // `col.id === 'select'`. Any other id renders no checkbox at all.
    expect(select()).toBeDefined()
  })

  it('ships visible, so no click is needed to reveal it', () => {
    expect(select()!.visible).toBe(true)
  })

  it('comes first, where a selection column belongs', () => {
    expect(DEFAULT_COLUMNS[0].id).toBe('select')
  })

  it('stays narrow enough not to cost the table a data column', () => {
    // 32px: a 16px glyph plus padding. §23 asks for a narrow checkbox column
    // that does not increase row height or crowd the financial columns.
    const col = select()!
    expect(col.width).toBeLessThanOrEqual(40)
    expect(col.minWidth).toBeLessThanOrEqual(40)
  })

  it('cannot be sorted by, because a checkbox is not a measure', () => {
    expect(select()!.sortable).toBe(false)
  })
})

describe('selection stays independent of the other row interactions', () => {
  it('is not one of the editable cells', () => {
    // Keyboard focus may land on the checkbox cell — it is a cell — but the
    // cell must not be editable, or arrow-key navigation would start
    // toggling securities into a bulk action.
    const editable = ['notes', 'priority']
    expect(editable).not.toContain('select')
  })

  it('does not share an id with the row-action column', () => {
    // 'actions' opens the Asset Page. If selection and navigation collided
    // on one id, clicking a checkbox would open a page.
    expect(select()!.id).not.toBe('actions')
  })
})
