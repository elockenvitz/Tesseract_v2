/**
 * The All Assets preset, and the two properties it exists to hold.
 *
 * 1. Every column it turns ON renders something. The surface declares ~40
 *    columns and the cell renderer handles 19; the rest render an empty cell
 *    while appearing in the picker, sortable, as though the firm simply holds
 *    no data for them.
 *
 * 2. It reaches a reader who already has saved column state, without
 *    discarding what that reader customised. This is the defect that made the
 *    preset necessary: with no version, `mergeSavedColumns` takes the "same
 *    preset" branch and the stored layout wins IN FULL, so no change to the
 *    defaults could reach any existing user of the surface.
 *
 * The RENDERABLE allow-list is checked against the REAL table source rather
 * than restated here, because a hand-maintained copy of "what the renderer
 * handles" is exactly the thing that drifts.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  ALL_ASSETS_COLUMN_PRESET,
  ALL_ASSETS_COLUMN_PRESET_VERSION,
  PORTFOLIO_COLUMNS,
  RENDERABLE,
  compareByWeight,
  compareByBooks,
  PRESET_VISIBLE,
  assertPresetIsRenderable,
  type PresetColumn,
} from '../all-assets-columns'
import { mergeSavedColumns, serializeColumns } from '../../../components/table/columnPersistence'
import type { PresenceMap } from '../../../hooks/useAssetPortfolioPresence'

/* The real baseline: DEFAULT_COLUMNS plus what the page adds. Parsed from
 * source rather than imported, because importing AssetTableView pulls a
 * 6,700-line component and its whole dependency graph into a unit test. */
const TABLE_SRC = readFileSync(
  path.resolve(__dirname, '../../../components/table/AssetTableView.tsx'),
  'utf8',
)

/** Column ids declared in DEFAULT_COLUMNS. */
function declaredColumnIds(): string[] {
  const start = TABLE_SRC.indexOf('export const DEFAULT_COLUMNS')
  expect(start).toBeGreaterThan(-1)
  const end = TABLE_SRC.indexOf('\n]', start)
  const block = TABLE_SRC.slice(start, end)
  return [...block.matchAll(/\{\s*id:\s*'([^']+)'/g)].map((m) => m[1])
}

/**
 * Column ids the render body has a `col.id === 'x'` branch for.
 *
 * Scoped to the row-cell region. The header also compares `col.id`, so
 * scanning the whole file would report `select` and `ticker` as renderable for
 * the wrong reason and, worse, would count a header-only id as a cell.
 */
function renderedColumnIds(): Set<string> {
  const start = TABLE_SRC.indexOf("{col.id === 'select' && (")
  expect(start).toBeGreaterThan(-1)
  const end = TABLE_SRC.indexOf("{col.id === 'actions' && renderRowActions", start)
  expect(end).toBeGreaterThan(start)
  const body = TABLE_SRC.slice(start, end)
  const ids = new Set(
    [...body.matchAll(/col\.id === '([a-z_A-Z]+)'/g)].map((m) => m[1]),
  )
  ids.add('actions') // renderRowActions covers it; see the page.
  return ids
}

const baseline = (): PresetColumn[] => [
  ...declaredColumnIds().map((id) => ({
    id,
    label: id,
    visible: false,
    width: 100,
    pinned: false,
  })),
  ...PORTFOLIO_COLUMNS,
  { id: 'actions', label: '', visible: true, width: 44, pinned: false },
]

describe('RENDERABLE matches the table it describes', () => {
  it('claims nothing the cell renderer cannot render', () => {
    const rendered = renderedColumnIds()
    /* `held` and `weight` come through renderExtraCell, not a col.id branch,
       so they are the only legitimate additions. */
    const viaExtraCell = new Set(['held', 'weight'])
    const overclaimed = [...RENDERABLE].filter(
      (id) => !rendered.has(id) && !viaExtraCell.has(id),
    )
    expect(overclaimed).toEqual([])
  })

  it('still knows about columns that render NOTHING, so the guard has work to do', () => {
    /* If this ever empties, every declared column renders and the allow-list
       is redundant. Until then it documents the real gap -- and proves the
       preset is filtering something rather than being trivially satisfied. */
    const declared = declaredColumnIds()
    const blank = declared.filter((id) => !RENDERABLE.has(id))
    expect(blank.length).toBeGreaterThan(0)
    // The ones the brief called out by name.
    expect(blank).toContain('price_target')
    expect(blank).toContain('upside')
    expect(blank).toContain('rating')
  })
})

describe('the preset exposes only columns that render', () => {
  /*
   * Lazy on purpose.
   *
   * The preset asserts its invariant when called, and calling it in the
   * describe BODY runs that at collection time -- where a throw reports
   * "no tests" for the whole file and names no property. An injection that
   * adds a blank id to PRESET_VISIBLE then produces a red file with no
   * statement of what broke, which is only marginally better than a pass.
   * Calling it inside each test makes the failure name itself.
   */
  const shaped = () => ALL_ASSETS_COLUMN_PRESET(baseline())
  const visibleIds = () => shaped().filter((c) => c.visible).map((c) => c.id)

  it('turns on nothing blank', () => {
    expect(visibleIds().filter((id) => !RENDERABLE.has(id))).toEqual([])
  })

  it('turns on the columns the brief asked for', () => {
    const visible = visibleIds()
    expect(visible).toContain('held')
    expect(visible).toContain('weight')
    expect(visible).toContain('sector')
    expect(visible).toContain('actions') // the Asset Page door stays open
  })

  it('leaves price_target OFF even if DEFAULT_COLUMNS turns it on', () => {
    const withBlankOn = baseline().map((c) =>
      c.id === 'price_target' ? { ...c, visible: true } : c,
    )
    const out = ALL_ASSETS_COLUMN_PRESET(withBlankOn)
    expect(out.find((c) => c.id === 'price_target')?.visible).toBe(false)
  })

  it('every id in PRESET_VISIBLE renders -- the actual invariant', () => {
    /*
     * This is the property, stated once. The first version enforced it with a
     * filter inside the preset that an injection proved was dead code: the
     * visible set is already a subset, so the branch never fired and deleting
     * it broke nothing.
     */
    expect([...PRESET_VISIBLE].filter((id) => !RENDERABLE.has(id))).toEqual([])
  })

  it('and the assertion FIRES when that invariant is broken', () => {
    /*
     * The guard proven able to observe its own failure mode, by calling it
     * with the broken input directly -- which is why it takes parameters.
     */
    expect(() =>
      assertPresetIsRenderable(['ticker', 'price_target'], RENDERABLE),
    ).toThrow(/price_target/)
    expect(() =>
      assertPresetIsRenderable(['ticker', 'price_target'], RENDERABLE),
    ).toThrow(/no cell renderer/)
    // ...and stays quiet on a good one.
    expect(() => assertPresetIsRenderable(['ticker'], RENDERABLE)).not.toThrow()
  })

  it('puts the portfolio columns next to the identity columns', () => {
    const order = shaped().map((c) => c.id)
    expect(order.indexOf('held')).toBe(order.indexOf('companyName') + 1)
    expect(order.indexOf('weight')).toBe(order.indexOf('held') + 1)
  })

  it('keeps unlisted columns in their original relative order', () => {
    const order = shaped().map((c) => c.id)
    expect(order.indexOf('pe_ratio')).toBeLessThan(order.indexOf('forward_pe'))
  })
})

describe('the preset reaches an existing reader without eating their layout', () => {
  /*
   * The exact defect: a stored blob written with NO version, which is what
   * every current reader of All Assets has.
   */
  it('a pre-version blob yields to the new baseline', () => {
    const old = [
      { id: 'held', visible: false, width: 64, pinned: false },
      { id: 'weight', visible: false, width: 84, pinned: false },
    ]
    const base = ALL_ASSETS_COLUMN_PRESET(baseline()) as any[]
    const merged = mergeSavedColumns(base, old, ALL_ASSETS_COLUMN_PRESET_VERSION)
    expect(merged.find((c) => c.id === 'held')?.visible).toBe(true)
    expect(merged.find((c) => c.id === 'weight')?.visible).toBe(true)
  })

  it('and the SAME blob with no version on both sides does NOT -- the bug', () => {
    /* Proof the version is what does the work, not the preset function. With
       version undefined on both sides this takes the "same preset" branch and
       the reader never sees the new columns. */
    const old = [{ id: 'held', visible: false, width: 64, pinned: false }]
    const base = ALL_ASSETS_COLUMN_PRESET(baseline()) as any[]
    const merged = mergeSavedColumns(base, old, undefined)
    expect(merged.find((c) => c.id === 'held')?.visible).toBe(false)
  })

  it('keeps a width the reader chose across the version bump', () => {
    const base = ALL_ASSETS_COLUMN_PRESET(baseline()) as any[]
    // Written against a PREVIOUS preset, with the reader having widened Company.
    const prev = base.map((c) =>
      c.id === 'companyName' ? { ...c, width: 220 } : c,
    )
    const reader = prev.map((c) =>
      c.id === 'companyName' ? { ...c, width: 400 } : c,
    )
    const blob = serializeColumns(reader, 'older-version', prev)
    const merged = mergeSavedColumns(base, blob, ALL_ASSETS_COLUMN_PRESET_VERSION)
    // Their width survives...
    expect(merged.find((c) => c.id === 'companyName')?.width).toBe(400)
    // ...and the new columns still arrive.
    expect(merged.find((c) => c.id === 'held')?.visible).toBe(true)
  })

  it('keeps a column the reader deliberately turned OFF', () => {
    const base = ALL_ASSETS_COLUMN_PRESET(baseline()) as any[]
    const prev = base.map((c) => ({ ...c }))
    const reader = prev.map((c) =>
      c.id === 'coverage' ? { ...c, visible: false } : c,
    )
    const blob = serializeColumns(reader, 'older-version', prev)
    const merged = mergeSavedColumns(base, blob, ALL_ASSETS_COLUMN_PRESET_VERSION)
    expect(merged.find((c) => c.id === 'coverage')?.visible).toBe(false)
    expect(merged.find((c) => c.id === 'held')?.visible).toBe(true)
  })
})

describe('sorting puts the book first and keeps unheld names out of it', () => {
  const presence: PresenceMap = new Map([
    ['a', { bookCount: 1, topWeightPct: 6.8, totalMarketValue: 100, books: [] }],
    ['b', { bookCount: 1, topWeightPct: 1.2, totalMarketValue: 20, books: [] }],
    ['c', { bookCount: 2, topWeightPct: 3.4, totalMarketValue: 50, books: [] }],
  ])
  const rows = [{ id: 'z' }, { id: 'b' }, { id: 'a' }, { id: 'y' }, { id: 'c' }]

  /*
   * BOTH directions are asserted, because the table inverts by calling
   * `cmp(b, a)` and the first version of this comparator used a `return 1`
   * sentinel to pin unheld names to the bottom. The inversion flipped that
   * sentinel, so "unheld always last" silently became "unheld FIRST in
   * descending" -- the default sort on the surface. A test of the ascending
   * direction alone passes on that bug.
   */
  it('descending (the default): positions first, largest first, unheld last', () => {
    const cmp = compareByWeight(presence)
    const out = [...rows].sort((x, y) => cmp(y, x)).map((r) => r.id)
    expect(out.slice(0, 3)).toEqual(['a', 'c', 'b'])
    expect(out.slice(3).sort()).toEqual(['y', 'z'])
  })

  it('ascending: unheld first, then the smallest position up', () => {
    const cmp = compareByWeight(presence)
    const out = [...rows].sort(cmp).map((r) => r.id)
    expect(out.slice(0, 2).sort()).toEqual(['y', 'z'])
    expect(out.slice(2)).toEqual(['b', 'c', 'a'])
  })

  it('book count sorts the same way in descending', () => {
    const cmp = compareByBooks(presence)
    const out = [...rows].sort((x, y) => cmp(y, x)).map((r) => r.id)
    expect(out[0]).toBe('c') // 2 books
    expect(out.slice(3).sort()).toEqual(['y', 'z'])
  })
})
