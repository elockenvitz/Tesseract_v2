/**
 * Phase A: what a bulk action is allowed to touch, and what has to refresh
 * after it.
 *
 * Both behaviours here were real defects found by driving the running app
 * against the staging database, not by reading the code:
 *
 *  - A security selected and then filtered out of view stayed in the set the
 *    bulk verbs acted on. The reader saw "1 selected" over a table that no
 *    longer contained the row, and a destructive verb reached it anyway.
 *  - A move writes to two lists. The pane's `item_count` came from a fifth
 *    query key that no mutation invalidated, so the pane kept the pre-move
 *    numbers for both lists until something unrelated refetched.
 *
 * These are source assertions, which is the weaker kind. They are here
 * because the behaviour they pin lives in a 5,000-line virtualised table
 * whose selection state is not reachable without mounting the whole surface;
 * the browser run is the real evidence and is recorded in the session report.
 * Each one is pinned to the exact expression that was wrong, so restoring the
 * old code fails the test by name.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

const TABLE = read('src/components/table/AssetTableView.tsx')
const MEMBERSHIPS = read('src/hooks/lists/useAssetListMemberships.ts')
const DESTINATION = read('src/components/lists/ListDestinationDialog.tsx')

describe('a bulk action reaches only what the reader can see', () => {
  it('intersects the selection with the filtered rows before acting', () => {
    expect(TABLE).toMatch(/const visibleIds = new Set\(filteredAssets\.map\(a => a\.id\)\)/)
    expect(TABLE).toMatch(
      /const selectedArr = Array\.from\(selectedAssetIds\)\.filter\(id => visibleIds\.has\(id\)\)/,
    )
  })

  it('does not hand the raw selection set to the verbs', () => {
    /*
     * The exact line that was wrong, anchored on the end of the line rather
     * than on `\n` -- these files are CRLF, so a bare `\n` never matches and
     * the assertion passed against the defect it was written to catch.
     */
    expect(TABLE).not.toMatch(/const selectedArr = Array\.from\(selectedAssetIds\)\s*$/m)
  })

  it('says how many are excluded rather than dropping them silently', () => {
    expect(TABLE).toMatch(/const hiddenCount = selectedAssetIds\.size - selectedArr\.length/)
    expect(TABLE).toMatch(/hidden by the filter, not included/)
  })

  it('counts removable rows against the visible selection, not the whole set', () => {
    expect(TABLE).toMatch(/assets\.filter\(a => selectedArr\.includes\(a\.id\) && canRemoveRow/)
    expect(TABLE).not.toMatch(/assets\.filter\(a => selectedAssetIds\.has\(a\.id\) && canRemoveRow/)
  })

  it('still offers a way out when the filter hides every selected row', () => {
    expect(TABLE).toMatch(/none of them visible under this filter/)
  })
})

describe('bulk management does not sit behind a mode', () => {
  /*
   * ── What this block used to assert, and why it changed ─────────────────
   *
   * It required the string "Select securities for bulk actions" and
   * `aria-pressed={selectionMode}` — the label and pressed-state of the
   * Select button. Its purpose was to stop bulk management from hiding
   * behind one unlabelled 16px glyph among six.
   *
   * That purpose is now met by removing the button: the checkbox column is
   * permanent, so there is no mode to announce and no glyph to label. The
   * old assertions are not weakened here, they are obsolete — a button that
   * does not exist cannot carry a name. What replaces them is the stronger
   * invariant, that nothing gates selection at all.
   *
   * These stay source-text assertions, matching the rest of this file,
   * because the alternative is rendering a 7,200-line component. The
   * structural half of the contract — the column's id, visibility and width
   * — is asserted against the exported DEFAULT_COLUMNS in
   * components/table/__tests__/persistent-selection.test.ts.
   */

  it('has no toggle that turns selection on', () => {
    // The state is a constant now. A `useState` here would mean the mode is
    // back, and the first thing a mode does is hide the checkboxes again.
    expect(TABLE).not.toMatch(/useState\(false\)[^\n]*\/\/\s*selectionMode/)
    expect(TABLE).not.toMatch(/setSelectionMode/)
    expect(TABLE).toMatch(/const selectionMode = true/)
  })

  it('does not render a pressed-state control for it', () => {
    expect(TABLE).not.toMatch(/aria-pressed=\{selectionMode\}/)
    expect(TABLE).not.toMatch(/'Cancel selection'/)
  })

  it('leaves clearing the selection to the bulk toolbar', () => {
    // Clearing must still exist — it is the way out of a selection — and it
    // must not also leave a mode, which is what used to hide the column.
    expect(TABLE).toMatch(/const clearSelection = useCallback\(\(\) => \{/)
    const clear = TABLE.slice(TABLE.indexOf('const clearSelection = useCallback'))
    expect(clear.slice(0, clear.indexOf('}, [')))
      .not.toMatch(/setSelectionMode/)
  })

  it('does not let a stored column preference bury the checkbox', () => {
    // `select` is structural. Reading `c.visible` for it would let a stored
    // `false` delete copy, move and remove outright, with nothing on screen
    // to say why — the mirror of the resurrected-column defect recorded in
    // columnPersistence.ts.
    expect(TABLE).not.toMatch(/find\(c => c\.id === 'select' && c\.visible\)/)
    expect(TABLE).toMatch(/find\(c => c\.id === 'select'\)/)
  })

  it('still shows the bulk toolbar only when something is selected', () => {
    // No reserved vertical space for actions nobody asked for.
    expect(TABLE).toMatch(/selectionMode && selectedAssetIds\.size > 0/)
  })
})

describe('a membership change refreshes the pane that counts it', () => {
  it('invalidates the pane surfaces alongside the four asset-scoped keys', () => {
    const fn = MEMBERSHIPS.slice(MEMBERSHIPS.indexOf('export function invalidateAssetListMembership'))
    const body = fn.slice(0, fn.indexOf('\n}'))
    for (const key of [
      'asset-list-memberships',
      'asset-context-lists',
      'asset-lists-for-link',
      'asset-lists',
      'asset-list-items',
      'list-surfaces',
    ]) {
      expect(body).toContain(key)
    }
  })

  it('invalidates the pane counts after a copy or move, which touches two lists', () => {
    expect(DESTINATION).toMatch(/queryKey: \['list-surfaces'\]/)
  })
})
