/**
 * SCREENABLE_FIELDS — registry of asset fields that can appear in a
 * screen's criteria, along with their type and valid operators.
 *
 * Adding a new field:
 *   1. Add an entry here
 *   2. Make sure the asset object has the field (or extend the
 *      enriched-asset shape in useScreenResults)
 *   3. The evaluator dispatches on `type`, so no evaluator change is
 *      needed unless you add a new type.
 */

import type { ScreenFieldType, ScreenOperator } from './screen-types'

/**
 * How much of the universe this field can actually answer for.
 *
 * This is metadata about the DATA, not about the code. A field whose column
 * exists but is empty still screens — it just returns "insufficient data"
 * for every security, which reads to a user as a broken screen unless the
 * picker says so up front. §16 of the screening brief forbids exposing a
 * field as functional when it cannot evaluate actual securities, so the
 * picker filters and labels on this.
 *
 *   available    — populated for substantially the whole universe
 *   partial      — genuinely populated, genuinely incomplete; the
 *                  insufficient-data bucket is the point, not a fault
 *   unpopulated  — the column exists and no security carries a value
 *   requires-data— needs a financial-data source the app does not have
 */
export type FieldAvailability = 'available' | 'partial' | 'unpopulated' | 'requires-data'

export interface ScreenableField {
  key: string
  label: string
  type: ScreenFieldType
  /** Operators allowed for this field, in display order. */
  operators: ScreenOperator[]
  /** Defaults to 'available' when unstated. */
  availability?: FieldAvailability
  /** The authoritative table or derivation this field reads. */
  source?: string
  /** Shown beside the field when availability is not 'available'. */
  availabilityNote?: string
  /** Display unit, for the picker and the criteria chips. */
  unit?: string
  /** Grouping in the field selector. */
  category?: string
  /** For enum types: the fixed option list. Omitted for free-form text. */
  options?: Array<{ value: string; label: string }>
  /**
   * Resolver: given an asset, return the comparable value.
   * Handles type coercion (e.g. market_cap string → number).
   */
  getValue: (asset: any) => unknown
}

// Shared operator bundles
const TEXT_OPS: ScreenOperator[]   = ['contains', 'not_contains', 'equals', 'not_equals', 'is_empty', 'is_not_empty']
const ENUM_OPS: ScreenOperator[]   = ['is', 'is_not', 'in', 'not_in', 'is_empty', 'is_not_empty']
const NUMBER_OPS: ScreenOperator[] = ['gt', 'gte', 'lt', 'lte', 'between', 'is_empty', 'is_not_empty']
const DATE_OPS: ScreenOperator[]   = ['before', 'after', 'within_last_days', 'is_empty', 'is_not_empty']

const parseNumeric = (v: unknown): number | null => {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : null
}

export const SCREENABLE_FIELDS: ScreenableField[] = [
  // ── Identifiers ─────────────────────────────────────────────
  { key: 'symbol',        label: 'Symbol',        type: 'text', operators: TEXT_OPS, getValue: a => a?.symbol ?? '' },
  { key: 'company_name',  label: 'Company',       type: 'text', operators: TEXT_OPS, getValue: a => a?.company_name ?? '' },

  // ── Classification ──────────────────────────────────────────
  { key: 'sector',        label: 'Sector',        type: 'text', operators: TEXT_OPS, getValue: a => a?.sector ?? null },
  // 2 of 39 securities carry an industry (staging, 2026-12-18). It screens,
  // but 37 of them land in insufficient-data, so the picker warns first.
  {
    key: 'industry', label: 'Industry', type: 'text', operators: TEXT_OPS,
    category: 'Security classification', availability: 'partial',
    source: 'assets.industry',
    availabilityNote: 'Recorded for a small minority of securities.',
    getValue: a => a?.industry ?? null,
  },
  { key: 'country',       label: 'Country',       type: 'text', operators: TEXT_OPS, getValue: a => a?.country ?? null },
  { key: 'exchange',      label: 'Exchange',      type: 'text', operators: TEXT_OPS, getValue: a => a?.exchange ?? null },
  {
    key: 'priority',      label: 'Priority',      type: 'enum', operators: ENUM_OPS,
    options: [
      { value: 'high',   label: 'High'   },
      { value: 'medium', label: 'Medium' },
      { value: 'low',    label: 'Low'    }
    ],
    getValue: a => a?.priority ?? null
  },
  {
    key: 'process_stage', label: 'Process stage', type: 'enum', operators: ENUM_OPS,
    options: [
      { value: 'none',        label: 'None'         },
      { value: 'monitor',     label: 'Monitor'      },
      { value: 'prioritized', label: 'Prioritized'  },
      { value: 'initiated',   label: 'Initiated'    },
      { value: 'in_progress', label: 'In progress'  },
      { value: 'research',    label: 'Research'     },
      { value: 'analysis',    label: 'Analysis'     },
      { value: 'monitoring',  label: 'Monitoring'   },
      { value: 'review',      label: 'Review'       },
      { value: 'recommend',   label: 'Recommend'    },
      { value: 'action',      label: 'Action'       },
      { value: 'archived',    label: 'Archived'     },
      { value: 'outdated',    label: 'Outdated'     }
    ],
    getValue: a => a?.process_stage ?? null
  },

  // ── Market data ─────────────────────────────────────────────
  //
  // `assets.current_price` and `assets.market_cap` are both EMPTY: 0 of the
  // 39 registered securities carry a value in either column (measured on
  // staging, 2026-12-18). They stay in the registry so a saved screen naming
  // them still loads and still reads as unevaluable rather than vanishing,
  // but they are marked unpopulated so the field picker does not offer them
  // as working filters. `last_close` below is the field that answers.
  {
    key: 'current_price', label: 'Price (assets.current_price)', type: 'number',
    operators: NUMBER_OPS, category: 'Market & performance',
    availability: 'unpopulated', source: 'assets.current_price', unit: '$',
    availabilityNote: 'Not populated for any security. Use Last close.',
    getValue: a => parseNumeric(a?.current_price),
  },
  {
    key: 'market_cap', label: 'Market cap', type: 'number',
    operators: NUMBER_OPS, category: 'Market & performance',
    availability: 'unpopulated', source: 'assets.market_cap', unit: '$',
    availabilityNote: 'Not populated for any security. Requires a fundamentals source.',
    getValue: a => parseNumeric(a?.market_cap),
  },

  // Derived in useScreenResults from `price_history_cache` — the same table
  // the List row's Market column and the inspector chart read, so a screen
  // cannot disagree with the row it renders. These are DAILY CLOSES, not
  // intraday quotes.
  {
    key: 'last_close', label: 'Last close', type: 'number',
    operators: NUMBER_OPS, category: 'Market & performance',
    availability: 'available', source: 'price_history_cache.close', unit: '$',
    getValue: a => parseNumeric(a?._lastClose),
  },
  /*
   * The two SERIES fields, and the only ones still bounded by a read
   * budget. A 1M or 6M return needs a close from ~30 or ~180 days back as
   * well as today's, so they come from `useListPriceHistory`, which
   * fetches ~130 closes per name and covers 48 names. Past that they are
   * null — insufficient data, never a zero return.
   *
   * Everything else priced on this surface now comes from
   * `useLatestCloses`, which covers the whole universe.
   */
  {
    key: 'return_1m', label: '1M return', type: 'number',
    operators: NUMBER_OPS, category: 'Market & performance',
    availability: 'partial', source: 'price_history_cache.close', unit: '%',
    availabilityNote: 'Needs a price series; evaluated for the first 48 securities read.',
    getValue: a => parseNumeric(a?._return1M),
  },
  {
    key: 'return_6m', label: '6M return', type: 'number',
    operators: NUMBER_OPS, category: 'Market & performance',
    availability: 'partial', source: 'price_history_cache.close', unit: '%',
    availabilityNote: 'Needs a price series; evaluated for the first 48 securities read.',
    getValue: a => parseNumeric(a?._return6M),
  },
  {
    key: 'price_age_days', label: 'Price age', type: 'number',
    operators: NUMBER_OPS, category: 'Market & performance',
    availability: 'available', source: 'price_history_cache.date', unit: 'days',
    getValue: a => parseNumeric(a?._priceAgeDays),
  },
  {
    key: 'has_price_history', label: 'Price history on file', type: 'text',
    operators: ['is_empty', 'is_not_empty'], category: 'Market & performance',
    availability: 'available', source: 'price_history_cache',
    /*
     * This used to read "empty also when the security fell outside the
     * read budget" — which made the field unusable, because the reader
     * could not tell a security the firm has never priced from one the
     * page simply had not fetched. The whole-universe read removed the
     * second case: empty now means the cache holds no recent close. On
     * production that is ~696 of 912 assets, which have never been
     * ingested.
     */
    availabilityNote: 'Empty when the cache holds no recent close for the security.',
    getValue: a => a?._priceCovered ?? null,
  },

  // ── Research content (presence is the useful dimension) ─────
  { key: 'thesis',          label: 'Thesis',           type: 'text', operators: TEXT_OPS, getValue: a => a?.thesis ?? null },
  { key: 'where_different', label: 'Where different',  type: 'text', operators: TEXT_OPS, getValue: a => a?.where_different ?? null },
  { key: 'risks_to_thesis', label: 'Risks to thesis',  type: 'text', operators: TEXT_OPS, getValue: a => a?.risks_to_thesis ?? null },
  { key: 'quick_note',      label: 'Quick note',       type: 'text', operators: TEXT_OPS, getValue: a => a?.quick_note ?? null },
  { key: 'completeness',    label: 'Completeness (%)', type: 'number', operators: NUMBER_OPS, getValue: a => parseNumeric(a?.completeness) },

  // ── Timestamps ──────────────────────────────────────────────
  { key: 'created_at', label: 'Created',       type: 'date', operators: DATE_OPS, getValue: a => a?.created_at ?? null },
  { key: 'updated_at', label: 'Last updated',  type: 'date', operators: DATE_OPS, getValue: a => a?.updated_at ?? null },

  // ── Price targets (from useScreenResults joins) ─────────────
  // Presence fields return 'yes' when present, null otherwise —
  // users filter with is_empty / is_not_empty.
  { key: 'has_any_target',  label: 'Has any price target',  type: 'text', operators: ['is_empty', 'is_not_empty'], getValue: a => a?._hasAnyTarget ?? null },
  { key: 'has_bull_target', label: 'Has bull target',       type: 'text', operators: ['is_empty', 'is_not_empty'], getValue: a => a?._hasBullTarget ?? null },
  { key: 'has_base_target', label: 'Has base target',       type: 'text', operators: ['is_empty', 'is_not_empty'], getValue: a => a?._hasBaseTarget ?? null },
  { key: 'has_bear_target', label: 'Has bear target',       type: 'text', operators: ['is_empty', 'is_not_empty'], getValue: a => a?._hasBearTarget ?? null },
  { key: 'base_target_price', label: 'Base target ($)',     type: 'number', operators: NUMBER_OPS, getValue: a => parseNumeric(a?._baseTargetPrice) },
  { key: 'bull_target_price', label: 'Bull target ($)',     type: 'number', operators: NUMBER_OPS, getValue: a => parseNumeric(a?._bullTargetPrice) },
  { key: 'bear_target_price', label: 'Bear target ($)',     type: 'number', operators: NUMBER_OPS, getValue: a => parseNumeric(a?._bearTargetPrice) },
  /*
   * ── These are SCENARIO implied returns, not expected return ──────────
   *
   * Each is one analyst price target for one scenario, over the latest
   * daily close: (target − close) / close. That is not a
   * probability-weighted expected value, and it is not a firm-established
   * expected return — neither of which this surface computes, and neither
   * of which may be implied by a label here. The labels name the scenario
   * for exactly that reason, and the notes say what the figure is so a
   * reader cannot mistake "Base upside" for "what we expect to make".
   */
  {
    key: 'base_upside_pct', label: 'Base upside (%)', unit: '%', category: 'Research & conviction',
    type: 'number', operators: NUMBER_OPS, getValue: a => parseNumeric(a?._baseUpsidePct),
    source: 'analyst_price_targets (base) ÷ price_history_cache close',
    availabilityNote: 'Base-case target over the latest close. Not a probability-weighted expected return.',
  },
  {
    key: 'bull_upside_pct', label: 'Bull upside (%)', unit: '%', category: 'Research & conviction',
    type: 'number', operators: NUMBER_OPS, getValue: a => parseNumeric(a?._bullUpsidePct),
    source: 'analyst_price_targets (bull) ÷ price_history_cache close',
    availabilityNote: 'Bull-case target over the latest close. Not a probability-weighted expected return.',
  },
  {
    key: 'bear_upside_pct', label: 'Bear upside (%)', unit: '%', category: 'Research & conviction',
    type: 'number', operators: NUMBER_OPS, getValue: a => parseNumeric(a?._bearUpsidePct),
    source: 'analyst_price_targets (bear) ÷ price_history_cache close',
    availabilityNote: 'Bear-case target over the latest close. Not a probability-weighted expected return.',
  },

  // ── Coverage ────────────────────────────────────────────────
  { key: 'has_coverage',   label: 'Has coverage',   type: 'text',   operators: ['is_empty', 'is_not_empty'], getValue: a => a?._hasCoverage ?? null },
  { key: 'analyst_name',   label: 'Analyst',        type: 'text',   operators: TEXT_OPS, getValue: a => a?._analystNames ?? null },
  { key: 'coverage_count', label: 'Analyst count',  type: 'number', operators: NUMBER_OPS, getValue: a => parseNumeric(a?._coverageCount) }
]

export const FIELDS_BY_KEY = new Map(SCREENABLE_FIELDS.map(f => [f.key, f]))

export function getField(key: string): ScreenableField | undefined {
  return FIELDS_BY_KEY.get(key)
}

/** Unstated availability means the field is populated. */
export function fieldAvailability(f: ScreenableField): FieldAvailability {
  return f.availability ?? 'available'
}

/**
 * The fields the picker offers as working filters.
 *
 * `unpopulated` and `requires-data` fields are excluded: offering a filter
 * that cannot answer for a single security is the misleading-registry case
 * §16 rules out. They remain in SCREENABLE_FIELDS so a screen saved before
 * this build still loads and reads as unevaluable rather than silently
 * dropping its condition.
 */
export function selectableFields(): ScreenableField[] {
  return SCREENABLE_FIELDS.filter(f => {
    const a = fieldAvailability(f)
    return a === 'available' || a === 'partial'
  })
}

// ── Human labels for operators ────────────────────────────────

export const OPERATOR_LABELS: Record<ScreenOperator, string> = {
  contains:         'contains',
  not_contains:     'does not contain',
  equals:           'equals',
  not_equals:       'does not equal',
  is:               'is',
  is_not:           'is not',
  in:               'is one of',
  not_in:           'is none of',
  gt:               '>',
  gte:              '≥',
  lt:               '<',
  lte:              '≤',
  between:          'between',
  before:           'before',
  after:            'after',
  within_last_days: 'in the last (days)',
  is_empty:         'is empty',
  is_not_empty:     'is not empty'
}
