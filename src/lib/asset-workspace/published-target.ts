/* The src-side copy of the rule. The edge module holding the same rule is a
   DENO module: it is outside the app's tsconfig graph and does not resolve
   from here. Importing it is what broke twelve unrelated suites -- an
   unresolved import fails in everything that reaches it, not in one file.
   `lib/valuation/__tests__/weighted-scenarios-mirror.test.ts` runs both
   copies over the same inputs so they cannot drift. */
import { weightedScenarioValue } from '../valuation/weighted-scenarios'

/**
 * Which number the asset header publishes, and what that number means.
 *
 * ── The defect this replaces ───────────────────────────────────────────────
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
 * ── The rule ───────────────────────────────────────────────────────────────
 *
 * Weights that sum to 100 give a blend, and the blend is the honest single
 * number. Anything else has no blend to publish, so one case is shown and the
 * reader is told it is one of several. One official case keeps the old
 * behaviour, which was always right for exactly that case.
 *
 * The weighting rule is imported from the module ACT AI uses, not restated
 * here, so the header and the assistant cannot report two different weighted
 * values for the same three cases.
 */

/** One row of `analyst_price_targets`, as the workspace query selects it. */
export interface OfficialTargetRow {
  price?: number | string | null
  probability?: number | string | null
  is_official?: boolean | null
  scenarios?: { name?: string | null } | null
}

export type TargetBasis =
  | { kind: 'probability_weighted'; caseCount: number }
  | { kind: 'one_of_many'; caseCount: number; caseName: string | null }
  | { kind: 'single'; caseCount: 1 }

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
}

export function selectPublishedTarget(rows: readonly OfficialTargetRow[] | null | undefined): PublishedTarget {
  const official = (rows || []).filter(
    (r) => r?.is_official && Number.isFinite(Number(r.price)) && Number(r.price) > 0,
  )

  if (official.length === 0) return { value: null, basis: null, freshnessRow: null }

  if (official.length === 1) {
    return {
      value: Number(official[0].price),
      basis: { kind: 'single', caseCount: 1 },
      freshnessRow: official[0],
    }
  }

  const weighted = weightedScenarioValue(
    official.map((r) => ({ price: r.price, probability: r.probability })),
    null,
  )

  if (weighted.value != null) {
    return {
      value: weighted.value,
      basis: { kind: 'probability_weighted', caseCount: official.length },
      freshnessRow: null,
    }
  }

  // Several official cases, no usable weights. Showing one is the only option
  // left; naming it is what keeps that from reading as the firm's number.
  return {
    value: Number(official[0].price),
    basis: {
      kind: 'one_of_many',
      caseCount: official.length,
      caseName: official[0].scenarios?.name ?? null,
    },
    freshnessRow: official[0],
  }
}
