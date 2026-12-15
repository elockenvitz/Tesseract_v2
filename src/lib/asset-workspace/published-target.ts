/* The src-side copy of the weighting rule. The edge module holding the same
   rule is a DENO module: it is outside the app's tsconfig graph and does not
   resolve from here. Importing it is what broke twelve unrelated suites -- an
   unresolved import fails in everything that reaches it, not in one file.
   `lib/valuation/__tests__/weighted-scenarios-mirror.test.ts` runs both
   copies over the same inputs so they cannot drift. */
import { weightedScenarioValue } from '../valuation/weighted-scenarios'
import { supersedes, type TargetRow } from '../signals/current-ladder'

/**
 * Which number the asset header publishes, and what that number means.
 *
 * ── Defect 1: the header published one arbitrary case ─────────────────────
 *
 * The header strip used to take `rows.find(t => t.is_official)` from an
 * unordered query and print it as "firm target" with its implied upside.
 *
 * Every asset in this book with an official target has MORE than one. Bull,
 * Base and Bear are each `is_official` -- officially the firm's cases, not
 * officially the firm's number. Measured on staging, Brightwater: 22 assets
 * with an official target, 22 of them with several, 20 of those carrying
 * weights that sum to 100.
 *
 * So the strip published whichever row happened to come back first. On $NVDA
 * that was the BULL case: 240, labelled "+94.1%", labelled "firm target",
 * against a weighted value of 159.50 and a 123.62 price. Across the 20
 * weighted assets the bull case sits an average of $129.75 above the weighted
 * value. A PM reading the header was reading the best case and being told it
 * was the firm's.
 *
 * ── Defect 2: weighting ACROSS AUTHORS ────────────────────────────────────
 *
 * Fixing defect 1 by weighting every official row introduced a second,
 * quieter error. `is_official` is set by a trigger from
 * `is_covering_analyst(asset_id, user_id)` and is NEVER cleared when coverage
 * moves, so a previous coverer's row stays official indefinitely. On staging,
 * Brightwater: 24 author-ladders across 22 assets -- $AMZN and $GOOGL each
 * carry a stale official row from the PM's 2025 coverage alongside the
 * analyst's current December-2026 ladder.
 *
 * Weighting all four $AMZN rows sums to 125%, so the blend was refused and
 * the fallback published one case again -- the arbitrary bull, exactly the
 * defect above. And had two partial ladders happened to sum near 100, it
 * would have silently averaged two different people's views into a single
 * number presented as the firm's.
 *
 * So one case contributes ONE rung, chosen by the same precedence
 * `selectCurrentLadders` uses -- official first, then newest, then greatest
 * id -- imported rather than restated, so the ladder the Review Cases surface
 * draws and the number this header prints cannot disagree about whose Bear
 * case is current.
 *
 * ── What the three bases mean ─────────────────────────────────────────────
 *
 *   probability_weighted  Every current official case carries a weight and
 *                         the weights sum to 100. This is the firm's
 *                         established view, and the only basis on which a
 *                         single number stands for the whole framework.
 *
 *   one_of_many           Several official cases, no usable set of weights.
 *                         There IS no firm number; one case is shown and
 *                         named as one case, because showing nothing where a
 *                         target exists reads as "no target".
 *
 *   single                Exactly one official case. An individual analyst's
 *                         target for one scenario -- not a weighted view, and
 *                         so not labelled as though the firm had blended
 *                         anything.
 *
 * None of them is labelled "firm target". The old label claimed an authority
 * the data never carried, and it was the word that made the bull case read as
 * the house view.
 *
 * The weighting rule itself is imported from the module ACT AI uses, not
 * restated here, so the header and the assistant cannot report two different
 * weighted values for the same three cases.
 */

/** One row of `analyst_price_targets`, as the workspace query selects it. */
export interface OfficialTargetRow {
  id?: string | null
  scenario_id?: string | null
  user_id?: string | null
  price?: number | string | null
  probability?: number | string | null
  is_official?: boolean | null
  created_at?: string | null
  updated_at?: string | null
  scenarios?: { name?: string | null } | null
}

export type TargetBasis =
  | { kind: 'probability_weighted'; caseCount: number; authorCount: number }
  | { kind: 'one_of_many'; caseCount: number; caseName: string | null; authorCount: number }
  | { kind: 'single'; caseCount: 1; caseName: string | null; authorCount: 1 }

export interface PublishedTarget {
  /** The number to show, or null when there is no official case at all. */
  value: number | null
  basis: TargetBasis | null
  /**
   * The single case the freshness verdict belongs to, or null where the
   * published number is a blend.
   *
   * A horizon belongs to a case. "Does this still stand?" has no answer for a
   * blend of three cases with three different dates, so where the number is
   * blended the caller judges the whole ladder instead -- `scenarioFreshness`
   * reports `mixed` rather than picking a winner.
   */
  freshnessRow: OfficialTargetRow | null
  /**
   * The current official case per scenario, after collapse. Exposed so a
   * caller can reason about the ladder that produced the number rather than
   * the raw rows, which may still hold a superseded author's version.
   */
  cases: OfficialTargetRow[]
}

const priced = (r: OfficialTargetRow): boolean =>
  Number.isFinite(Number(r?.price)) && Number(r.price) > 0

/**
 * One official row per case.
 *
 * Keyed by `scenario_id`, falling back to something unique per row: a target
 * with no scenario cannot be a newer version OF anything, so it stands alone.
 * That matches `selectCurrentLadders`, which keys the same way for the same
 * reason.
 *
 * The fallback uses the row's POSITION, not its id. `selectCurrentLadders`
 * can use `row:${id}` because every row it sees came from the database with
 * one; a caller here may pass a literal without an id, and `row:undefined`
 * would then be the same key for every such row -- collapsing a whole ladder
 * into its first rung. The index is always distinct.
 */
function currentOfficialCases(rows: readonly OfficialTargetRow[]): OfficialTargetRow[] {
  const winners = new Map<string, OfficialTargetRow>()
  rows.forEach((r, i) => {
    const key = r.scenario_id ?? `row:${String(r.id ?? `@${i}`)}`
    const held = winners.get(key)
    if (!held || supersedes(r as TargetRow, held as TargetRow)) winners.set(key, r)
  })
  return [...winners.values()]
}

const countAuthors = (rows: readonly OfficialTargetRow[]): number =>
  new Set(rows.map((r) => r.user_id ?? '')).size

export function selectPublishedTarget(
  rows: readonly OfficialTargetRow[] | null | undefined,
): PublishedTarget {
  const official = (rows || []).filter((r) => r?.is_official && priced(r))

  if (official.length === 0) {
    return { value: null, basis: null, freshnessRow: null, cases: [] }
  }

  /* Collapse BEFORE counting or weighting. Counting first would report "4
     cases" for an asset that has three, and weighting first is defect 2. */
  const cases = currentOfficialCases(official)
  const authorCount = countAuthors(cases)

  if (cases.length === 1) {
    return {
      value: Number(cases[0].price),
      basis: {
        kind: 'single',
        caseCount: 1,
        caseName: cases[0].scenarios?.name ?? null,
        authorCount: 1,
      },
      freshnessRow: cases[0],
      cases,
    }
  }

  const weighted = weightedScenarioValue(
    cases.map((r) => ({ price: r.price, probability: r.probability })),
    null,
  )

  if (weighted.value != null) {
    return {
      value: weighted.value,
      basis: { kind: 'probability_weighted', caseCount: cases.length, authorCount },
      freshnessRow: null,
      cases,
    }
  }

  /* Several official cases, no usable weights. Showing one is the only option
     left; naming it is what keeps that from reading as the firm's number.
     Sorted so the case shown does not depend on the order PostgREST returned
     the rows in. */
  const shown = [...cases].sort((a, b) =>
    Number(b.price) - Number(a.price)
    || String(a.id ?? '').localeCompare(String(b.id ?? '')),
  )[0]

  return {
    value: Number(shown.price),
    basis: {
      kind: 'one_of_many',
      caseCount: cases.length,
      caseName: shown.scenarios?.name ?? null,
      authorCount,
    },
    freshnessRow: shown,
    cases,
  }
}
