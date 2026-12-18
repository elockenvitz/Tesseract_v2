import type { ColumnConfig } from '../table/AssetTableView'

/**
 * Three readings of one list.
 *
 * ── What a preset is, and what it is not ──────────────────────────────────
 *
 * It is a column ORDER and a visibility set over the same rows, the same
 * query and the same signals. There is no second dataset, no second table and
 * no per-view fetch: `useListRowSignals` and `useListPriceHistory` already
 * carry everything all three views render, so switching is a re-layout and
 * nothing more. That is why it is instant, and why it cannot change what the
 * list contains — which is the property that makes it safe to leave the
 * reader's scroll position and selection alone across a switch.
 *
 * ── Why each view exists ──────────────────────────────────────────────────
 *
 * MONITOR answers "what moved". It leads with the market and keeps the
 * investment view beside it, because a price move only matters against what
 * the desk believes.
 *
 * RESEARCH answers "what do we think, and is it still true". Rating and
 * conviction lead; the target and its upside follow; then the age of the
 * written case, the weight of evidence behind it, and what has landed since
 * anyone last confirmed it. The last of those is the column the surface
 * exists for — a case nobody has revisited while the facts moved is the
 * failure this product is meant to catch.
 *
 * DECIDE answers "what is owed, by whom, and how big". It is ordered by the
 * work tier, so the names with a decision outstanding are at the top without
 * the reader sorting anything.
 *
 * ── Storage ───────────────────────────────────────────────────────────────
 *
 * Each view persists its own column layout, because a width that suits a
 * thesis column is wrong for a price one and a reader who tunes Research
 * should not find Monitor rearranged. Monitor deliberately keeps the
 * ORIGINAL, unsuffixed key so customisations made before presets existed
 * survive on the default view rather than being silently discarded.
 */

export type ListView = 'monitor' | 'research' | 'decide'

export const LIST_VIEWS: ReadonlyArray<{ id: ListView; label: string; hint: string }> = [
  { id: 'monitor', label: 'Monitor', hint: 'what moved' },
  { id: 'research', label: 'Research', hint: 'what we think' },
  { id: 'decide', label: 'Decide', hint: 'what is owed' },
]

export const DEFAULT_LIST_VIEW: ListView = 'monitor'

/**
 * The reading order per view. Columns absent from a view are hidden, never
 * removed — every one stays a click away in the picker, and a reader who
 * turns one back on keeps it (saved state layers over this baseline).
 */
const VIEW_ORDER: Record<ListView, string[]> = {
  /*
   * Monitor's market is FOUR columns, not one composed cell.
   *
   * `list_market` held price, change and the shape together. That reads well
   * alone and badly in a watchlist: the three cannot be sorted
   * independently, and the numbers sit at a different offset on every row so
   * they cannot be scanned down a column. Separate columns put each figure
   * on its own axis, which is what comparing twenty names actually needs.
   */
  monitor: [
    'select', 'ticker',
    'list_last',
    'list_1m',
    'list_6m',
    'list_trend',
    'list_view',
    'list_exposure',
    'list_work',
  ],
  research: [
    'select', 'ticker',
    /*
     * `list_view` ONLY. It renders the rating, the target and the upside;
     * `list_valuation` renders the target and the upside -- a strict subset,
     * and it sat in the very next column. Every row read "not rated $720.00
     * +1.0%" immediately followed by "$720.00 +1.0%", which costs a column
     * slot in the mode that has the most to say and teaches a reader that
     * two headings can mean one thing.
     */
    'list_view',
    'list_case',
    'list_evidence',
    'list_changed',
    'list_market',
    'list_owner',
  ],
  decide: [
    'select', 'ticker',
    /*
     * `list_work` already carries the stage: it renders "ADD · Recommendation
     * ready". `list_stage` then rendered "Recommendation ready" beside it, so
     * the two columns restated one fact.
     *
     * `list_sizing` is gone for a harder reason: it CANNOT render. It needs
     * `trade_queue_items.proposed_weight`, which is NULL on all 37 rows, so
     * the column was a heading with nothing under it on every row for every
     * user. It stays defined and available from column settings, so it
     * returns the day sizing is actually captured -- it is just not holding
     * a default slot it cannot fill.
     *
     * `list_evidence` takes the space: deciding what is owed on a name is
     * better served by how much research stands behind it than by a second
     * copy of its stage.
     */
    'list_work',
    'list_owner',
    'list_age',
    'list_evidence',
    'list_valuation',
    'list_exposure',
  ],
}

/** Every list-owned column, so anything off a view can be hidden explicitly. */
const ALL_LIST_COLUMNS = [
  'list_market', 'list_view', 'list_exposure', 'list_work', 'list_valuation',
  'list_last', 'list_1m', 'list_6m', 'list_trend',
  'list_case', 'list_evidence', 'list_changed', 'list_owner',
  'list_stage', 'list_age', 'list_sizing',
]

/**
 * Columns from the generic table that no List view wants on its default line.
 *
 * Carried over from the five-zone preset: the conceptual columns above state
 * these already, and a default line that scrolls horizontally is a line
 * nobody reads.
 */
const ALWAYS_HIDDEN = new Set([
  'priority', 'workflows', 'updated', 'list_assignee', 'list_tags',
  /*
   * Company is not dropped — it moves INTO the ticker cell as a second line.
   * `AssetTableView` composes it there whenever this column is hidden, so the
   * identity reads as one object instead of two columns of equal weight, and
   * the width it was using goes to the investment state.
   */
  'companyName',
  // The list's own process state. Real, but it answers a question about this
  // list rather than about the security, and the inspector's Overview shows it.
  'list_status',
  /*
   * Absorbed into MARKET, which carries price, the move and the month as one
   * answer. Still in the picker for anyone who wants the scalar back.
   */
  'price', 'change',
  /*
   * Off every default line: empty for almost every name in practice, and a
   * 112px column of em-dashes is the clearest possible signal that a table is
   * a database grid. One click away in the picker.
   */
  'coverage',
])

const WIDTH: Record<string, number> = {
  ticker: 190,
  list_market: 168,
  list_last: 90,
  list_1m: 85,
  list_6m: 85,
  list_trend: 135,
  list_view: 180,
  list_exposure: 150,
  list_work: 210,
  list_valuation: 118,
  list_case: 124,
  list_evidence: 84,
  list_changed: 230,
  list_owner: 104,
  /*
   * 160, because the longest desk stage label is "Recommendation ready" and
   * truncating it to "Recommendation…" loses the half that says what is
   * owed. The width taken back comes off Work and Owner on the same line,
   * so the Decide preset still fits a laptop pane — `list-view-presets`
   * asserts that total.
   */
  list_stage: 160,
  /* One line. "8 mo" wrapped at 64. */
  list_age: 72,
  list_sizing: 162,
}

/*
 * Who takes the slack on a wide pane.
 *
 * Every column on a view's line takes some: a line that grows only two of
 * them leaves the rest stranded at their floor beside a gap, which is the
 * sparse-spreadsheet look the preset exists to remove. Identity and the
 * columns carrying WORDS take the most; a figure needs only its digits.
 */
const GROW: Record<string, number> = {
  /*
   * Slack goes to the columns that carry WORDS, not to the ones that carry a
   * short figure.
   *
   * Measured at 1440px before this: ticker 325px for a six-character symbol,
   * and VIEW 209px standing empty on every row because almost nothing in the
   * corpus is rated. Roughly a third of the table was reserved for content
   * that is either tiny or absent. A watchlist earns its width by showing
   * more names and longer reasons, not wider gaps.
   */
  /*
   * Rebalanced against the measured line, not re-guessed.
   *
   * At 1920 these weights gave ATTENTION 626px -- 39% of the table -- for a
   * two-line cell whose longest real string ("ADD · Recommendation ready" over
   * "2 new research") needs about 210. Meanwhile SECURITY sat at 212 and
   * truncated "The Procter & Gamble C…" and "UnitedHealth Group Inc…" on every
   * row. The table was spending its widest column on whitespace and clipping
   * the one thing every row must be identifiable by.
   *
   * The note below still holds -- Work earns the most slack, and the fix for
   * the old 325px ticker was right -- but 8 against 0.6 is a thirteen-to-one
   * split, and a company name is not a wide gap. Work stays the largest
   * single weight; it no longer takes three-quarters of everything.
   */
  /*
   * ── Measured again in DECIDE, where the surplus is largest ──
   *
   * Decide shows seven columns, so each absorbs more of the leftover width
   * than it does on the fuller Monitor line. At 1,656px that put 479px under
   * WORK for a cell using 192 -- 287px of void in the widest column on the
   * view -- while SECURITY beside it ran at 373 of its 391 and had been
   * truncating company names before the last rebalance.
   *
   * A table that fills its container cannot have less slack, only slack in a
   * better place. So the weight moves to the column that can spend it: the
   * name every row is identified by. Work keeps more than the ~210 its
   * longest real string needs and stops being the view's emptiest column.
   *
   * It stops at 2.4 rather than going lower because Work must stay above
   * MARKET (2): the sparkline's width is part of what it says, but a column
   * carrying words outranks it, and `list-row-cells.test.tsx` holds that
   * line. 2.0 crossed it -- the test caught the regression, so the value
   * moved, not the test.
   */
  ticker: 3.0,
  list_work: 2.4,
  list_changed: 4,
  list_market: 2,
  /* The numeric columns barely grow: a price needs its digits and nothing
     more, and every pixel they take is a pixel off the reason a name needs
     attention. Trend takes a little so the shape stays legible. */
  list_last: 0.15,
  list_1m: 0.15,
  list_6m: 0.15,
  list_trend: 0.5,
  list_view: 0.4,
  list_exposure: 0.5,
  list_sizing: 1.2,
  list_case: 0.6,
  list_owner: 0.6,
  list_stage: 0.8,
  list_valuation: 0.5,
  list_evidence: 0.3,
  list_age: 0.3,
}

/*
 * Nothing is right-aligned, deliberately.
 *
 * Every conceptual cell leads with a figure that carries no column label of
 * its own, so the figure IS the heading — and a right-aligned numeric band is
 * what made the old line read as a spreadsheet rather than a watchlist.
 * `list-row-cells.test.tsx` pins this for `list_valuation` specifically.
 */
const RIGHT: ReadonlySet<string> = new Set<string>()

const LABEL: Record<string, string> = {
  ticker: 'Security',
  list_market: 'Market',
  list_last: 'Last',
  list_1m: '1M',
  list_6m: '6M',
  list_trend: 'Trend',
  list_view: 'View',
  list_exposure: 'Exposure',
  list_work: 'Attention',
  list_valuation: 'Target',
  list_case: 'Case',
  list_evidence: 'Evidence',
  list_changed: 'Changed since review',
  list_owner: 'Owner',
  list_stage: 'Stage',
  list_age: 'Age',
  list_sizing: 'Sizing change',
}

/** Attention reads better than Work on Monitor; Recommendation on Decide. */
const LABEL_BY_VIEW: Partial<Record<ListView, Record<string, string>>> = {
  decide: { list_work: 'Recommendation' },
}

/**
 * The columns a view refuses to show, for the persistence layer.
 *
 * `presetFor` already sets `visible: false` on these, but a stored layout is
 * merged AFTER the preset and could turn them back on. See the
 * `forcedHidden` note in `columnPersistence`.
 */
export function forcedHiddenFor(view: ListView): ReadonlySet<string> {
  const shown = new Set(VIEW_ORDER[view])
  const out = new Set<string>(ALWAYS_HIDDEN)
  for (const id of ALL_LIST_COLUMNS) if (!shown.has(id)) out.add(id)
  return out
}

export function presetFor(view: ListView) {
  const order = VIEW_ORDER[view]
  const rank = new Map(order.map((id, i) => [id, i]))
  const shown = new Set(order)
  const labels = { ...LABEL, ...(LABEL_BY_VIEW[view] ?? {}) }

  return function listViewPreset(base: ColumnConfig[]): ColumnConfig[] {
    const adjusted = base.map(col => {
      const width = WIDTH[col.id] ?? col.width
      const align = RIGHT.has(col.id) ? ('right' as const) : col.align
      const grow = GROW[col.id] ?? col.grow
      const label = labels[col.id] ?? col.label
      const hidden = ALWAYS_HIDDEN.has(col.id)
        || (ALL_LIST_COLUMNS.includes(col.id) && !shown.has(col.id))
      if (hidden) return { ...col, visible: false, width, align, grow, label }
      // Everything the view names is visible, including a column a previous
      // view had hidden — otherwise switching to Decide would show no Stage.
      return { ...col, visible: shown.has(col.id) ? true : col.visible, width, align, grow, label }
    })
    // Stable: equal ranks (everything off the order) keep their incoming order.
    return adjusted
      .map((col, i) => ({ col, i }))
      .sort((a, b) => {
        const ra = rank.get(a.col.id) ?? order.length + a.i
        const rb = rank.get(b.col.id) ?? order.length + b.i
        return ra - rb
      })
      .map(x => x.col)
  }
}

/**
 * Bumped whenever an order, width or hidden set above changes.
 *
 * `mergeSavedColumns` uses this to tell "the reader moved this" from "the
 * product moved this", so a stale token silently keeps an old layout. See
 * `columnPersistence.ts`.
 */
/* Bumped so the rebalanced weights actually reach a reader who already has a
   saved layout -- without it the change is invisible to everyone but a new
   seat, which is the quietest way for a layout fix to look applied and not be. */
export const LIST_COLUMN_PRESET_VERSION = 'lists-v4-decide-slack-2026-12-18'

/**
 * One saved layout per view.
 *
 * Monitor keeps the unsuffixed key on purpose: it is the default view and the
 * key customisations were written under before presets existed, so they carry
 * over instead of being dropped.
 */
export function storageKeyFor(base: string | undefined, view: ListView): string | undefined {
  if (!base) return base
  return view === 'monitor' ? base : `${base}_${view}`
}
