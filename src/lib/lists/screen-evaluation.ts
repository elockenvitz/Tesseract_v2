/**
 * Three-valued screen evaluation: match, non-match, or insufficient data.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * `screen-evaluator.ts` answers `boolean`. On an institutional screen that is
 * the wrong number of answers, and it produces two distinct financial errors
 * that a boolean cannot even express.
 *
 * 1. A NEGATED CONDITION MATCHES A MISSING VALUE.
 *
 *    `not_contains` is implemented as `!matchText(actual, expected)`, and
 *    `matchText` returns false when `actual` is null. So a security with no
 *    thesis at all SATISFIES "thesis does not contain China". The same holds
 *    for `is_not`, `not_equals` and `not_in`: a security whose sector was
 *    never recorded matches "sector is not Technology" and lands in the
 *    result set as though the firm had checked.
 *
 * 2. "FAILS THE TEST" AND "WE DO NOT KNOW" ARRIVE AS THE SAME ANSWER.
 *
 *    Every positive comparison on a missing value returns false. A security
 *    with no internal price target is reported as failing "expected return
 *    above 15%" exactly as a security the firm has priced at 2% does. The
 *    first is an absence of work; the second is a view. A screen that cannot
 *    distinguish them cannot be used to find research gaps, which is one of
 *    the things this product is for.
 *
 * ── The rule ─────────────────────────────────────────────────────────────
 *
 * A missing input yields `null` — "insufficient data" — and null propagates
 * through AND and OR the way an institutional screener requires:
 *
 *   AND   any false → false;  else any null → null;  else true
 *   OR    any true  → true;   else any null → null;  else false
 *
 * So a definitive failure still excludes a security even when another
 * condition is unknown (there is no point asking about the rest), while a
 * screen that is only unknown reports itself as unknown rather than
 * silently discarding the security.
 *
 * The presence operators `is_empty` / `is_not_empty` are the deliberate
 * exception: their entire subject is whether the value exists, so they are
 * total and never return null. They are how a user asks "show me the ones we
 * have not covered".
 *
 * ── Relationship to the boolean evaluator ────────────────────────────────
 *
 * `evaluateCriteria` keeps its signature and its callers. It is now defined
 * as `tri === true`, which preserves the matched set exactly and changes
 * only what the surrounding UI is able to say about the rest. Saved
 * `screen_criteria` trees are read unchanged; this is an evaluation change,
 * not a schema change.
 */

import type { ScreenCriteria, ScreenGroup, ScreenRule } from './screen-types'
import { isScreenGroup } from './screen-types'
import { getField } from './screen-fields'

/** Match, non-match, or "not enough information to say". */
export type TriState = true | false | null

/**
 * The price a screen's expected-return fields divide by.
 *
 * Narrowly typed on purpose. This read was `market.lastClose?.price` for one
 * commit — `LatestClose` carries `close`, not `price`, so it was `undefined`
 * for every security and the whole research-intelligence category reported
 * "insufficient data" for all 39. The typecheck did not stop it: the repo's
 * error ratchet sat seven errors below its ceiling, so one more fitted
 * underneath and the guard still said PASS.
 *
 * Keeping the shape explicit here means a wrong field name is a compile
 * error in a file with no error budget to hide in, and the behaviour is
 * covered by a test rather than by a number.
 *
 * Returns null for a missing, zero or negative close. A non-positive close
 * is a bad cache row, not a price, and letting it through would produce an
 * infinite or wildly wrong expected return rather than an honest blank.
 */
export function screenPriceBasis(
  market: { lastClose?: { close: number; date: string } | null } | null | undefined,
): number | null {
  const close = market?.lastClose?.close
  return typeof close === 'number' && Number.isFinite(close) && close > 0 ? close : null
}

/**
 * Expected return against the screen's price basis.
 *
 * `null` when either side is missing, never 0. §20: a security without an
 * internal price target does not have a 0% expected return.
 */
export function screenUpsidePct(
  targetPrice: number | null | undefined,
  basis: number | null,
): number | null {
  if (targetPrice == null || !Number.isFinite(targetPrice)) return null
  if (basis == null) return null
  return ((targetPrice - basis) / basis) * 100
}

/**
 * AND over three-valued inputs.
 *
 * An empty condition list is `true`: a screen with nothing in it matches
 * everything, which is what a half-built screen should preview as.
 */
export function triAnd(values: readonly TriState[]): TriState {
  if (values.length === 0) return true
  if (values.includes(false)) return false
  if (values.includes(null)) return null
  return true
}

/** OR over three-valued inputs. Empty is `true`, same reasoning as AND. */
export function triOr(values: readonly TriState[]): TriState {
  if (values.length === 0) return true
  if (values.includes(true)) return true
  if (values.includes(null)) return null
  return false
}

/** Evaluate a whole criteria tree. `null`/absent criteria match everything. */
export function evaluateCriteriaTri(
  asset: unknown,
  criteria: ScreenCriteria | null | undefined,
): TriState {
  if (!criteria) return true
  return evaluateGroupTri(asset, criteria)
}

export function evaluateGroupTri(asset: unknown, group: ScreenGroup): TriState {
  if (!group.rules || group.rules.length === 0) return true
  const parts = group.rules.map(node =>
    isScreenGroup(node) ? evaluateGroupTri(asset, node) : evaluateRuleTri(asset, node),
  )
  return group.combinator === 'OR' ? triOr(parts) : triAnd(parts)
}

/**
 * Evaluate one condition.
 *
 * Returns `null` when the SECURITY's value is missing, and also when the
 * RULE itself is not answerable — an empty threshold, a non-finite number, a
 * reversed range, an empty category list, an unparseable date, a field that
 * is no longer in the registry. An unanswerable rule is not a failing rule:
 * reporting it as false would quietly drop securities because the user had
 * not finished typing.
 */
export function evaluateRuleTri(asset: unknown, rule: ScreenRule): TriState {
  const field = getField(rule.field)
  // A retired or misspelled field cannot be evaluated. Not "no security
  // matches it" — that would silently empty a saved screen whose field was
  // removed, and report the emptiness as a finding about the market.
  if (!field) return null

  const actual = field.getValue(asset)

  // ── Presence: total by construction, never null ───────────────────────
  if (rule.op === 'is_empty') return isEmpty(actual)
  if (rule.op === 'is_not_empty') return !isEmpty(actual)

  // Everything below is unanswerable without a value on the security.
  if (isEmpty(actual)) return null

  switch (rule.op) {
    case 'contains':
    case 'not_contains': {
      const hit = matchText(actual, rule.value, 'contains')
      if (hit === null) return null
      return rule.op === 'contains' ? hit : !hit
    }
    case 'equals':
    case 'not_equals': {
      const hit = matchText(actual, rule.value, 'equals')
      if (hit === null) return null
      return rule.op === 'equals' ? hit : !hit
    }
    case 'is':
    case 'is_not': {
      if (isEmpty(rule.value)) return null
      const hit = String(actual) === String(rule.value)
      return rule.op === 'is' ? hit : !hit
    }
    case 'in':
    case 'not_in': {
      const arr = asArray(rule.value)
      // An empty category list states no test. Treating it as "matches
      // nothing" would make an unfinished condition look like a result.
      if (arr.length === 0) return null
      const hit = arr.includes(String(actual))
      return rule.op === 'in' ? hit : !hit
    }
    case 'gt':  return compareNumber(actual, rule.value, (a, b) => a > b)
    case 'gte': return compareNumber(actual, rule.value, (a, b) => a >= b)
    case 'lt':  return compareNumber(actual, rule.value, (a, b) => a < b)
    case 'lte': return compareNumber(actual, rule.value, (a, b) => a <= b)
    case 'between': {
      const n = toNumber(actual)
      if (n == null) return null
      const [lo, hi] = Array.isArray(rule.value) ? rule.value : [undefined, undefined]
      const loN = toNumber(lo)
      const hiN = toNumber(hi)
      if (loN == null || hiN == null) return null
      // A reversed range is a typo, not a filter that excludes the world.
      if (loN > hiN) return null
      return n >= loN && n <= hiN
    }
    case 'before':
    case 'after': {
      const a = toDate(actual)
      const b = toDate(rule.value)
      if (a == null || b == null) return null
      return rule.op === 'before' ? a.getTime() < b.getTime() : a.getTime() > b.getTime()
    }
    case 'within_last_days': {
      const a = toDate(actual)
      const days = toNumber(rule.value)
      if (a == null || days == null || days < 0) return null
      return a.getTime() >= Date.now() - days * 86_400_000
    }
    default:
      // An operator this build does not implement is unknown, not false.
      return null
  }
}

/** One condition's verdict, for the "why did this match?" panel. */
export interface RuleVerdict {
  ruleId: string
  field: string
  /** Registry label, or the raw key if the field has been retired. */
  label: string
  op: ScreenRule['op']
  /** What the security actually carried, for display beside the verdict. */
  actual: unknown
  verdict: TriState
  /** Set when the field is not in the registry at all. */
  unknownField?: true
}

/**
 * Flatten a tree into one verdict per condition, in tree order.
 *
 * This is the data behind §20's requirement to show why a security matched,
 * failed, or could not be evaluated. It deliberately returns facts and no
 * prose: the deterministic engine owns whether a condition passed, and
 * anything that narrates it — including ACT AI — reads this rather than
 * forming its own opinion.
 */
export function explainCriteria(
  asset: unknown,
  criteria: ScreenCriteria | null | undefined,
): RuleVerdict[] {
  if (!criteria) return []
  const out: RuleVerdict[] = []
  const walk = (group: ScreenGroup) => {
    for (const node of group.rules) {
      if (isScreenGroup(node)) { walk(node); continue }
      const field = getField(node.field)
      out.push({
        ruleId: node.id,
        field: node.field,
        label: field?.label ?? node.field,
        op: node.op,
        actual: field ? field.getValue(asset) : undefined,
        verdict: evaluateRuleTri(asset, node),
        ...(field ? {} : { unknownField: true as const }),
      })
    }
  }
  walk(criteria)
  return out
}

/** Totals for the result bar. Every security lands in exactly one bucket. */
export interface ScreenCounts {
  total: number
  matched: number
  failed: number
  insufficient: number
}

export function countScreenResults(
  assets: readonly unknown[],
  criteria: ScreenCriteria | null | undefined,
): ScreenCounts {
  let matched = 0, failed = 0, insufficient = 0
  for (const a of assets) {
    const r = evaluateCriteriaTri(a, criteria)
    if (r === true) matched++
    else if (r === false) failed++
    else insufficient++
  }
  return { total: assets.length, matched, failed, insufficient }
}

// ── Helpers ─────────────────────────────────────────────────────────────

function isEmpty(v: unknown): boolean {
  if (v == null) return true
  if (typeof v === 'string') return v.trim() === ''
  if (Array.isArray(v)) return v.length === 0
  if (typeof v === 'number') return !Number.isFinite(v)
  return false
}

function asArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(s => s.trim() !== '')
  if (v == null) return []
  const s = String(v)
  return s.trim() === '' ? [] : [s]
}

/** `null` means "the comparison could not be made", not "no match". */
function matchText(actual: unknown, expected: unknown, mode: 'contains' | 'equals'): TriState {
  if (actual == null || expected == null) return null
  const a = String(actual).toLowerCase().trim()
  const b = String(expected).toLowerCase().trim()
  if (!b) return null
  return mode === 'contains' ? a.includes(b) : a === b
}

function toNumber(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : null
}

function compareNumber(
  actual: unknown,
  expected: unknown,
  cmp: (a: number, b: number) => boolean,
): TriState {
  const a = toNumber(actual)
  const b = toNumber(expected)
  if (a == null || b == null) return null
  return cmp(a, b)
}

function toDate(v: unknown): Date | null {
  if (v == null || v === '') return null
  const d = v instanceof Date ? v : new Date(String(v))
  return Number.isNaN(d.getTime()) ? null : d
}
