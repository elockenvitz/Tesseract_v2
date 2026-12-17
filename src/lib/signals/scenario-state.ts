/**
 * Where the price sits relative to a scenario ladder, derived once.
 *
 * ── Why this is a module and not a chain of conditions in JSX ──────────────
 *
 * The same three questions — which case is nearest, is anything on the other
 * side of the price, are these weights a distribution — were answered
 * independently by the builder, the ladder, the case list and the distribution
 * pane. They disagreed in ways that showed: the card said "below your base
 * case" on a ladder whose bear case was at the same price and equally breached,
 * and it called an unweighted mean an expected value while the pane beside it
 * refused to compute one.
 *
 * One derivation, four readers.
 */

export interface StateCase {
  id?: string
  name: string
  price: number
  /** Percent, 0-100. Null where the analyst did not assign one. */
  probability?: number | null
  timeframe?: string | null
}

/**
 * WHOSE cases these are. The card used to say "every case you modelled"
 * unconditionally, and that was false in the common case.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * `analyst_price_targets` is keyed `(organization_id, scenario_id, user_id)`,
 * so one scenario can hold a case from EVERY analyst in the organization at
 * once. The ladder the card renders is a merge across those rows, and
 * `is_official` is a per-analyst flag, not a per-firm one — two analysts can
 * both hold an official Base.
 *
 * Measured in Brightwater on staging: GOOGL Base is held at $215 by Mitchell
 * and $185 by Thompson, both `is_official`. The card rendered "above your
 * highest case of $215" to a reader who was neither of them. Three separate
 * falsehoods in one line: it was not the reader's case, $215 was not the
 * highest case on the name, and "every case" described a merge the reader had
 * no way to see.
 *
 * So the three states the product actually has must be said differently:
 *
 *   - `mine`        — every case on the ladder is the viewer's own.
 *   - `single`      — all of them belong to ONE other analyst, named.
 *   - `disagreeing` — several analysts hold cases, and they are not one view.
 *   - `firm`        — an explicitly established firm-level case.
 *
 * `firm` is deliberately NOT inferred from `is_official`. A firm case is a
 * thing somebody established on purpose; `is_official` only records that an
 * analyst marked their own case as their standing one. Treating the flag as a
 * firm position is the exact conflation this type exists to stop, and there is
 * no table behind `firm` yet — it is here so the copy is right on the day one
 * arrives, not so it can be faked from the flag.
 *
 * `unknown` is the DEFAULT and must stay the default. A caller that has not
 * resolved authorship gets wording that claims nothing about ownership, which
 * is the only safe thing to render. Defaulting to `mine` is how the original
 * defect happened.
 */
export type CaseAuthorship =
  | { kind: 'mine' }
  | { kind: 'single'; analyst: string }
  | { kind: 'disagreeing'; analysts: number }
  | { kind: 'firm' }
  | { kind: 'unknown' }

/**
 * Where the price is, said in terms of the ladder rather than of one case.
 *
 * `below_all` and `above_all` are the states worth a card: the price has left
 * the range the analyst modelled entirely. `below_middle` and `above_middle`
 * are inside it — true, ordinary, and deliberately NOT emitted as cards today,
 * because the price being somewhere between bear and bull is the normal state
 * of every position. They exist here so the copy is correct if a caller ever
 * has one to render.
 */
export type ScenarioPosition = 'below_all' | 'below_middle' | 'above_middle' | 'above_all'

/**
 * Cases that share a price, kept together.
 *
 * A ladder with Bear and Base both at $800 has two cases and one price. Drawing
 * two dots at one coordinate hides one of them under the other, and saying
 * "below your base case" picks a winner arbitrarily — the sort is stable, so
 * which name appeared was an accident of insertion order.
 */
export interface CaseGroup {
  price: number
  cases: StateCase[]
  /** "Bear" or "Bear / Base". */
  label: string
  /**
   * Stable identity for this coordinate, independent of render order.
   *
   * Selection used to be an index, and two components indexed different things
   * — the dots mapped over CASES and the legend over GROUPS, both comparing
   * against one `picked` number. Selecting Bull (group 1) highlighted the case
   * at index 1, which is Base at $800: the wrong dot, on the ladder the
   * grouping exists to make unambiguous.
   *
   * Derived from the member case ids where they exist, so it survives a
   * re-sort, a refetch and a reorder of the raw array. Falls back to the price
   * for cases that have no id yet — a ladder rendered from an unsaved draft.
   */
  key: string
}

export interface ScenarioState {
  /** Ascending by price. */
  sorted: StateCase[]
  /** Ascending by price, cases at the same price merged. */
  groups: CaseGroup[]
  lowest: CaseGroup
  highest: CaseGroup
  position: ScenarioPosition
  /** True when every case sits on one side of the price. */
  oneSided: boolean
  /**
   * Probability-weighted expectation, or null.
   *
   * Null unless every case carries a probability AND they sum to 100 (±1) AND
   * the ladder shares one horizon. See `expectedBlockedBy` for which failed.
   */
  expectedValue: number | null
  /**
   * The plain mean of the case prices. Always computable, and NEVER an expected
   * value: an unweighted average of outcomes the analyst has not said are
   * equally likely is a description of the ladder's midpoint, not of what they
   * expect. Labelled "Case average" everywhere it appears.
   */
  caseAverage: number
  /** True only when `expectedValue` is a real probability-weighted number. */
  hasUsableProbabilities: boolean
  /** Why there is no expectation, when there could have been one. */
  expectedBlockedBy: string | null
}

/** Two prices this close are the same point on a ladder. */
const SAME_PRICE_EPSILON = 0.005

const pctFrom = (price: number, target: number) => (target - price) / price

/** Signed percentage move from the current price to a target. */
export function moveFrom(price: number, target: number): number {
  return pctFrom(price, target) * 100
}

/**
 * How far outside the modelled range the price is, as a percentage — or null.
 *
 * ── Why this is a function and not a number computed at each call site ────
 *
 * Because two call sites needed it and one of them was getting it by parsing a
 * rendered string. `scenarioLanguage` computes the gap to build a metric label
 * and formats it with `toFixed(0)`; `MobileDashboard`'s ranking adapter then
 * stripped the non-digits back out of that label and handed the result to
 * `feed-priority` as `deviationPct`.
 *
 * That worked for the two dislocation claims and was catastrophic for the
 * third. `at_expected` renders a PRICE as its metric — "$244", the
 * probability-weighted expected value — so the ranker read a fairly-valued name
 * as a 244% deviation, which is past `SEVERE_DEVIATION_PCT` and therefore the
 * maximum deviation band, inside tier 0. The one scenario claim that means
 * "nothing has left anything" was scoring as the most dislocated card the
 * product can produce.
 *
 * The fix is not a special case for that string. It is that ranking must read
 * structure. `null` here is a real answer and the important one: the price is
 * inside the range, so there is no dislocation to measure, and the scorer
 * treats a null deviation as the neutral band rather than as zero.
 *
 * ── Normalised by the boundary, not by the price ──────────────────────────
 *
 * `(price − bound) / bound`, the same arithmetic `scenarioLanguage` has always
 * used, so the number a dislocation ranks on is unchanged apart from no longer
 * being rounded to a whole percent on its way through a label.
 */
export function dislocationPct(price: number, s: ScenarioState): number | null {
  if (s.position === 'below_all') return Math.abs(pctFrom(s.lowest.price, price)) * 100
  if (s.position === 'above_all') return pctFrom(s.highest.price, price) * 100
  return null
}

/**
 * "Upside" or "downside", decided by the geometry rather than by the case name.
 *
 * A bear case ABOVE the current price is not downside. On GOOGL the price is
 * $350 against cases at $800 and $1,605, so every modelled outcome is a gain
 * and labelling the nearest one "Downside −128%" was both the wrong word and
 * the wrong sign.
 */
export function moveLabel(price: number, target: number): 'Upside' | 'Downside' {
  return target >= price ? 'Upside' : 'Downside'
}

/**
 * Bear before Base before Bull, whatever order the rows arrived in.
 *
 * A group at one price is labelled from its members, and "Base / Bear" reads as
 * a different thing from "Bear / Base" — the ladder has a direction and the
 * label should follow it. Names outside the convention keep their relative
 * order after the ones inside it, because an analyst's "Uber Bull" is theirs to
 * name and guessing where it belongs would be worse than leaving it put.
 *
 * NOTE: this ranks the names INSIDE a composite label ("Bear / Base", where
 * two cases share one price). It is not the ladder's display order, which is
 * driven by price in the rendering components. Flipping this to Bull-first
 * renames every composite group without touching the row order anyone
 * actually reads, so the display fix belongs in those components, not here.
 */
const RANK: Record<string, number> = { bear: 0, base: 1, bull: 2 }
const rankOf = (name: string) => RANK[name.trim().toLowerCase()] ?? 99

function labelFor(cases: StateCase[]): string {
  return [...cases]
    .sort((a, b) => rankOf(a.name) - rankOf(b.name))
    .map(c => c.name)
    .join(' / ')
}

/** See `CaseGroup.key`. */
function keyFor(cases: StateCase[], price: number): string {
  const ids = cases.map(c => c.id).filter(Boolean) as string[]
  return ids.length === cases.length
    ? ids.slice().sort().join('+')
    : `price:${price.toFixed(4)}`
}

export function groupCases(sorted: StateCase[]): CaseGroup[] {
  const groups: CaseGroup[] = []
  for (const c of sorted) {
    const last = groups[groups.length - 1]
    if (last && Math.abs(last.price - c.price) <= SAME_PRICE_EPSILON) {
      last.cases.push(c)
      last.label = labelFor(last.cases)
      last.key = keyFor(last.cases, last.price)
      continue
    }
    groups.push({ price: c.price, cases: [c], label: c.name, key: keyFor([c], c.price) })
  }
  return groups
}

export function deriveScenarioState(price: number, cases: StateCase[]): ScenarioState | null {
  const sorted = [...cases]
    .filter(c => Number.isFinite(c.price) && c.price > 0 && !!c.name?.trim())
    .sort((a, b) => a.price - b.price)
  if (sorted.length < 2) return null

  const groups = groupCases(sorted)
  const lowest = groups[0]
  const highest = groups[groups.length - 1]

  const position: ScenarioPosition =
    price < lowest.price ? 'below_all'
    : price > highest.price ? 'above_all'
    // Inside the range: which half, measured against the midpoint of the ends
    // rather than against a case called "Base", because not every ladder has
    // one and the name is the analyst's to choose.
    : price < (lowest.price + highest.price) / 2 ? 'below_middle'
    : 'above_middle'

  const oneSided = position === 'below_all' || position === 'above_all'

  /**
   * The weights, and whether they are a distribution.
   *
   * Kept identical to the builder's original rule rather than re-derived: a
   * set summing to 125 across six cases is the analyst's own numbers being
   * inconsistent, and normalising it would make the fair-value claim
   * unfalsifiable — no number they could enter would ever make the card
   * disagree with them.
   */
  const allWeighted = sorted.every(c =>
    typeof c.probability === 'number' && Number.isFinite(c.probability) && c.probability >= 0)
  const weightSum = allWeighted ? sorted.reduce((n, c) => n + (c.probability ?? 0), 0) : 0
  const weightsAreDistribution = allWeighted && Math.abs(weightSum - 100) <= 1

  const horizons = new Set(sorted.map(c => (c.timeframe ?? '').trim()).filter(Boolean))
  const singleHorizon = horizons.size <= 1

  const expectedValue = weightsAreDistribution && singleHorizon && weightSum > 0
    ? sorted.reduce((n, c) => n + c.price * (c.probability ?? 0), 0) / weightSum
    : null

  const expectedBlockedBy: string | null =
    !allWeighted ? null
    : !weightsAreDistribution ? `Probabilities sum to ${weightSum.toFixed(0)}%`
    : !singleHorizon ? `Mixed horizons: ${[...horizons].join(', ')}`
    : null

  return {
    sorted,
    groups,
    lowest,
    highest,
    position,
    oneSided,
    expectedValue,
    caseAverage: sorted.reduce((n, c) => n + c.price, 0) / sorted.length,
    hasUsableProbabilities: expectedValue != null,
    expectedBlockedBy,
  }
}

/**
 * The headline, the hero figure and the one-line summary, for a given state.
 *
 * Adaptive rather than templated per example: what makes the strongest claim is
 * a function of where the price sits, and the previous copy always named a
 * single case even when every case was breached.
 */
export function scenarioLanguage(
  price: number,
  s: ScenarioState,
  symbol: string,
  authorship: CaseAuthorship = { kind: 'unknown' },
): {
  headline: string
  metricValue: string
  metricLabel: string
  summary: string
  direction: 'good' | 'bad' | 'neutral'
} {
  const money = (v: number) => `$${v.toFixed(0)}`

  /**
   * The possessive, resolved once.
   *
   * `every` fills "trading above/below ___", `extreme` fills "Above/Below ___
   * of $X", and `closing` fills the summary. Only `mine` may say "you", and
   * only `firm` may say "the firm" — every other state describes the records
   * without asserting whose they are.
   */
  const words = ((): { every: string; extreme: (side: string) => string; closing: string } => {
    switch (authorship.kind) {
      case 'mine':
        return {
          every: 'every case you modelled',
          extreme: (side) => `your ${side} case`,
          closing: 'every case you wrote',
        }
      case 'single':
        return {
          every: `every case ${authorship.analyst} modelled`,
          extreme: (side) => `${authorship.analyst}'s ${side} case`,
          closing: `every case ${authorship.analyst} wrote`,
        }
      case 'disagreeing':
        // Says the number out loud. A reader who knows the ladder merges four
        // analysts reads "the highest case" correctly; one who thinks it is a
        // single view does not, and nothing else on the card tells them.
        return {
          every: `every case on file, from ${authorship.analysts} analysts`,
          extreme: (side) => `the ${side} case`,
          closing: 'every case on file',
        }
      case 'firm':
        return {
          every: "the firm's case",
          extreme: (side) => `the firm's ${side} case`,
          closing: "the firm's case",
        }
      case 'unknown':
      default:
        /*
         * Claims nothing about ownership, and is NO LONGER than the possessive
         * it replaces. That second property is load-bearing, not tidiness.
         *
         * These strings are width-calibrated elsewhere against their exact
         * text -- `tile-geometry.ts` cites "AMZN has passed every case you
         * wrote" at 36 characters, and `explore-visual.ts` fits "below your
         * lowest case" into a 178px mobile cell. A longer replacement could
         * truncate a mobile card, and mobile cannot be measured from the
         * tooling here (`resize_window` reports success while the viewport
         * stays 1920 wide), so "I think it still fits" would be a guess.
         *
         *   "every recorded case"  19 <= "every case you modelled"  23
         *   "the lowest case"      15 <= "your lowest case"         16
         *   "the highest case"     16 <= "your highest case"        17
         *
         * Every neutral form is shorter, so it cannot truncate worse than what
         * ships today. An earlier draft used "the lowest case on file" (23),
         * which is SEVEN characters longer than the string it replaces.
         */
        return {
          every: 'every recorded case',
          extreme: (side) => `the ${side} case`,
          closing: 'every recorded case',
        }
    }
  })()

  if (s.position === 'below_all') {
    // One derivation, shared with the ranker. See `dislocationPct`.
    const gap = dislocationPct(price, s) ?? 0
    return {
      // Every case, not the lowest one by name. Naming a single case
      // understates a ladder that has been breached end to end — and on a
      // ladder with a tie it named whichever case happened to sort first.
      headline: `${symbol} is trading below ${words.every}`,
      metricValue: `${gap.toFixed(0)}%`,
      metricLabel: `Below ${words.extreme('lowest')} of ${money(s.lowest.price)}`,
      // NOT a restatement of the headline.
      //
      // It was: "The market is pricing an outcome below every recorded
      // scenario" sat directly under "GOOGL is trading below every case you
      // modelled", which is the same sentence with different nouns. A card
      // has three jobs — what happened, why it matters, what you are being
      // asked — and spending the body restating the first leaves the second
      // unsaid. The body now frames the DECISION, which is the one thing
      // neither the headline nor the metric carries.
      summary: 'Either the thesis has broken or this is the best entry you modelled.',
      direction: 'bad',
    }
  }

  if (s.position === 'above_all') {
    const gap = dislocationPct(price, s) ?? 0
    return {
      headline: `${symbol} is trading above ${words.every}`,
      metricValue: `+${gap.toFixed(0)}%`,
      metricLabel: `Above ${words.extreme('highest')} of ${money(s.highest.price)}`,
      // Same rule as `below_all`: the consequence, not the observation.
      summary: `No stated upside is left — ${words.closing} now sits below the market.`,
      direction: 'good',
    }
  }

  /**
   * Inside the range. Named against the nearest case on each side rather than
   * against one called "Base" — the ladder does not promise that name exists.
   *
   * These states do not emit cards today; the copy is here so that a caller
   * rendering one is not left with below-all language on a ladder that is
   * intact.
   */
  const below = s.groups.filter(g => g.price > price)[0]
  const above = [...s.groups].reverse().filter(g => g.price <= price)[0]
  const nearestAbove = below ?? s.highest
  const nearestBelow = above ?? s.lowest
  return {
    headline: `${symbol} is trading between your ${nearestBelow.label} and ${nearestAbove.label} cases`,
    metricValue: `${moveFrom(price, nearestAbove.price) >= 0 ? '+' : ''}${moveFrom(price, nearestAbove.price).toFixed(0)}%`,
    metricLabel: `To your ${nearestAbove.label} case of ${money(nearestAbove.price)}`,
    summary: 'The price is inside the range you modelled.',
    direction: 'neutral',
  }
}
