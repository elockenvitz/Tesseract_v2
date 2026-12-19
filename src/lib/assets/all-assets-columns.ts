/**
 * What All Assets shows by default, and what it deliberately does not.
 *
 * Extracted from the page so it can be tested without rendering a 6,700-line
 * table, and so the preset and the list of columns that actually render live
 * next to each other -- the defect this fixes is precisely that they did not.
 *
 * ── 1. The default could not reach anyone ────────────────────────────────
 *
 * `AssetsListPage` passed a `storageKey` and no `columnPreset`, so the preset
 * version was `null` on both sides of `mergeSavedColumns`. That takes the
 * "same preset" branch, where the stored layout wins IN FULL -- and the
 * persist effect writes on every mount, so after one render every reader has
 * stored state. A change to `DEFAULT_COLUMNS` therefore could not reach a
 * single existing user of this surface, while looking correct to anyone
 * testing with a cleared browser.
 *
 * Opting in to `columnPreset` + `columnPresetVersion` moves it onto the
 * three-way merge that `columnPersistence.ts` already implements: a reader who
 * widened Company and turned Coverage off keeps both, and the columns they
 * never touched take the new default. The alternative -- bumping the storage
 * key -- would have discarded every width and pin on the surface.
 *
 * ── 2. Some columns render nothing ───────────────────────────────────────
 *
 * `DEFAULT_COLUMNS` declares roughly forty columns. The cell renderer has a
 * branch for nineteen. `price_target`, `upside`, `rating`, `market_cap`,
 * `volume`, `industry`, `stage`, `created`, `last_note` and every
 * fundamentals column are declared, offered in the column picker, sortable --
 * and render an empty cell.
 *
 * So RENDERABLE below is the allow-list, and the preset is asserted against it
 * rather than trusted. Turning on a column that renders blank is worse than
 * leaving it off: the reader concludes the firm holds no data for that field.
 *
 * Fixing those renderers is a separate change. This one stops the preset from
 * exposing them.
 */

import type { PresenceMap } from '../../hooks/useAssetPortfolioPresence'

/** What a column looks like for the preset. The table's own type has more. */
export interface PresetColumn {
  id: string
  label: string
  visible: boolean
  width: number
  minWidth?: number
  sortable?: boolean
  pinned?: boolean
  canUnpin?: boolean
  category?: string
  align?: 'left' | 'right' | 'center'
}

/**
 * Column ids the cell renderer has a branch for.
 *
 * Read off `AssetTableView`'s render body. `actions` is included because
 * `renderRowActions` covers it, and the two portfolio ids below are included
 * because `renderExtraCell` covers them -- both are real renderers, just not
 * `col.id ===` branches.
 *
 * Anything absent here renders an empty cell today. The list is asserted
 * against the real table by `__tests__/all-assets-columns.test.ts`, which
 * mounts the table and checks each cell is non-empty, so this cannot quietly
 * drift from the renderer it describes.
 */
export const RENDERABLE = new Set([
  'select', 'ticker', 'companyName', 'sector', 'coverage', 'workflows',
  'price', 'change', 'priority', 'thesis', 'bull_case', 'bear_case',
  'base_case', 'where_different', 'risks_to_thesis', 'notes', 'listNote',
  'updated', 'actions',
  // Supplied by this surface through renderExtraCell.
  'held', 'weight',
])

/**
 * The two columns that answer "does the firm own this".
 *
 * Caller-owned: the table holds no portfolio data, so these are passed as
 * `extraColumns` and rendered through `renderExtraCell`. No change to the
 * table was needed for them.
 */
export const PORTFOLIO_COLUMNS: PresetColumn[] = [
  {
    id: 'held',
    label: 'Held',
    visible: true,
    width: 64,
    minWidth: 56,
    sortable: true,
    pinned: false,
    category: 'core',
    align: 'center',
  },
  {
    id: 'weight',
    label: 'Weight',
    visible: true,
    width: 84,
    minWidth: 70,
    sortable: true,
    pinned: false,
    category: 'core',
    align: 'right',
  },
]

/**
 * Bump when the preset changes what the default should be.
 *
 * Dated rather than numbered so a reader can tell at a glance whether their
 * stored layout predates it.
 */
export const ALL_ASSETS_COLUMN_PRESET_VERSION = '2026-12-15-portfolio'

/** Left to right. Ids not in this list keep their relative order after it. */
const ORDER = [
  'select', 'ticker', 'companyName', 'held', 'weight',
  'price', 'change', 'sector', 'coverage', 'priority', 'workflows',
  'updated', 'actions',
]

/**
 * Columns the preset turns ON.
 *
 * `sector` is new to the default set: it was `visible: false` while being one
 * of the few research fields that both renders AND is populated on every row,
 * and a reference list without it cannot be scanned by anything but ticker.
 *
 * ── The invariant, and why the obvious guard was not one ─────────────────
 *
 * Every id here must be in RENDERABLE. The first version of this file
 * enforced that with a `if (!RENDERABLE.has(col.id)) visible = false` line
 * inside the preset -- which an injection proved was DEAD CODE: this set is
 * already a subset, so the line never fired, and removing it broke no test.
 * A guard that cannot be made to fail is decoration.
 *
 * So the invariant is asserted on this set directly, by the test and by
 * `assertPresetIsRenderable` below. Adding a blank column id here now fails
 * loudly instead of shipping an empty column.
 */
export const PRESET_VISIBLE = new Set([
  'select', 'ticker', 'companyName', 'held', 'weight',
  'price', 'change', 'sector', 'coverage', 'priority', 'workflows',
  'updated', 'actions',
])

/**
 * Throws when the preset would expose a column that renders nothing.
 *
 * Exported so the test can call it directly with a deliberately broken set --
 * the previous guard could only be tested through the preset, where it was
 * unreachable.
 */
export function assertPresetIsRenderable(
  visible: Iterable<string> = PRESET_VISIBLE,
  renderable: Set<string> = RENDERABLE,
): void {
  const blank = [...visible].filter((id) => !renderable.has(id))
  if (blank.length > 0) {
    throw new Error(
      `All Assets preset would show ${blank.length} column(s) with no cell ` +
      `renderer: ${blank.join(', ')}. Implement the renderer before adding ` +
      `the column to PRESET_VISIBLE, or the column reads as "no data".`,
    )
  }
}

/**
 * The curated default for All Assets.
 *
 * Must be referentially stable -- the table memoises its baseline on this
 * function's identity -- which is why it is a module-scope const and not an
 * inline arrow in the page.
 */
export const ALL_ASSETS_COLUMN_PRESET = <T extends PresetColumn>(base: T[]): T[] => {
  /*
   * Fails loudly rather than rendering a blank column.
   *
   * Cheap (two small sets, once per mount) and it is the only thing standing
   * between a one-word edit to PRESET_VISIBLE and a column that silently
   * tells every reader the firm holds no data for that field.
   */
  assertPresetIsRenderable()

  const shaped = base.map((col) => ({
    ...col,
    /* The base's own `visible` is deliberately ignored: the preset IS the
       default, so a flip in DEFAULT_COLUMNS must not leak onto this surface
       without passing through PRESET_VISIBLE. */
    visible: PRESET_VISIBLE.has(col.id),
  }))

  const rank = (id: string) => {
    const i = ORDER.indexOf(id)
    return i === -1 ? ORDER.length : i
  }
  // Stable within equal ranks: index breaks the tie, so unlisted columns keep
  // the order DEFAULT_COLUMNS gave them instead of being shuffled by sort.
  return shaped
    .map((col, i) => ({ col, i }))
    .sort((a, b) => rank(a.col.id) - rank(b.col.id) || a.i - b.i)
    .map(({ col }) => col)
}

/* ── Comparators for the caller-owned columns ──────────────────────────────
 *
 * ASCENDING. The table inverts for descending by calling `cmp(b, a)`, and
 * that detail decides the whole design here.
 *
 * The first version of this tried to pin unheld names to the bottom in BOTH
 * directions, with `return 1` for an absent weight. That cannot work: the
 * inversion flips the sentinel along with everything else, so "always last"
 * became "first in descending" -- which is the default sort on the surface,
 * so the opening screen would have been filled with the 18 names the firm does
 * NOT own. The comparator cannot see the direction, so it cannot special-case
 * one; the test below exercises both directions for exactly this reason.
 *
 * So an unheld name is treated as what it is to a sort: a value BELOW every
 * real weight. That gives
 *
 *   descending (the default)  positions first, largest first, unheld last
 *   ascending                 unheld first, then the smallest position up
 *
 * which is the conventional reading of "sort by weight" and is honest in both
 * directions, rather than correct in one and surprising in the other.
 */

/** Below every real weight. A weight is a percentage, so this cannot collide. */
const UNHELD = -1

const weightOf = (presence: PresenceMap, asset: { id?: string }): number => {
  const e = presence.get(String(asset?.id ?? ''))
  return e ? e.topWeightPct : UNHELD
}

export const compareByWeight = (presence: PresenceMap) =>
  (a: { id?: string }, b: { id?: string }): number =>
    weightOf(presence, a) - weightOf(presence, b)

export const compareByBooks = (presence: PresenceMap) =>
  (a: { id?: string }, b: { id?: string }): number => {
    // 0 books is already below every held count, so no sentinel is needed.
    const ab = presence.get(String(a?.id ?? ''))?.bookCount ?? 0
    const bb = presence.get(String(b?.id ?? ''))?.bookCount ?? 0
    return ab - bb
  }
