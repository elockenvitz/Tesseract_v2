/* The src-side copies of the valuation rule. The edge modules holding the
   same rules are DENO modules: they are outside the app's tsconfig graph and
   do not resolve from here. Importing one is what broke twelve unrelated
   suites -- an unresolved import fails in everything that reaches it, not in
   one file.

   `lib/valuation/__tests__/valuation-mirror.test.ts` runs both copies of BOTH
   rules over the same inputs, including the real AMZN, GOOGL and NVDA
   ladders, and requires identical output. An earlier version of this comment
   claimed such a test existed when it did not; it exists now. */
import { weightedScenarioValue } from '../valuation/weighted-scenarios'
import {
  authorNameOf,
  resolveValuationCases,
  type CaseAuthority,
  type ValuationCaseRow,
} from '../valuation/case-resolution'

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

/**
 * `authorCount` on a basis is how many people contributed to THE NUMBER SHOWN,
 * and it is 1 by construction: resolution picks one author and takes their
 * whole set, so a published number is never a blend of two people. It is kept
 * rather than dropped because a reader of a basis would otherwise have to know
 * that invariant to be sure of it.
 *
 * How many people are on the record AT ALL is `PublishedTarget.authorCount`,
 * which is the number a surface needs in order to say that somebody else has
 * published a conflicting case.
 */
export type TargetBasis =
  | { kind: 'probability_weighted'; caseCount: number; authorCount: 1 }
  | { kind: 'one_of_many'; caseCount: number; caseName: string | null; authorCount: 1 }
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
  /**
   * Official priced rows that are NOT in `cases`: another analyst's view, or
   * an older version of one of this author's own cases.
   *
   * Returned so a surface can say that somebody else is on the record. The one
   * thing that must not happen is deleting these to make the arithmetic tidy
   * -- a previous valuation and its attribution are part of the record, and a
   * conflicting perspective is information, not noise.
   */
  superseded: OfficialTargetRow[]
  /**
   * What the published number is entitled to be called.
   *
   * Never `firm_established`: `analyst_price_targets` has no column expressing
   * firm-level authority, and `is_official` records only that the covering
   * analyst wrote the row. See `lib/valuation/case-resolution`.
   */
  authority: CaseAuthority
  /** Distinct authors across every official priced row, `cases` included. */
  authorCount: number
  /**
   * Scenarios where two or more analysts are BOTH marked official.
   *
   * Passed straight through from `resolveValuationCases` rather than
   * recomputed, so the header cannot disagree with the ladder about whether a
   * contradiction exists. See that module for why it happens and why no
   * selector can fix it: `is_official` is never cleared when coverage moves.
   */
  conflictingOfficialScenarioIds: string[]
}

/**
 * Which case set the header publishes, and what it is allowed to call it.
 *
 * The collapse and the author rule now come from
 * `lib/valuation/case-resolution`, shared with ACT AI through a pinned mirror,
 * because the header and the assistant publishing different numbers for the
 * same asset is exactly what happens when each owns its own copy of "which
 * rows are the cases".
 */
/**
 * WHO else is on the record, by name.
 *
 * Lives here rather than inline in `useAssetWorkspace` because a derivation
 * inline in a query hook cannot be tested without standing up the query, and
 * an untested one is exactly how a UUID reaches a header. An injection that
 * replaced `authorNameOf` with `String(row.user_id)` passed every strip test,
 * because those feed the finished array in and never exercise the step that
 * builds it.
 *
 * Rules, each of which the tests pin:
 *   - the covering analyst is not an "other"; they are the one on screen
 *   - de-duplicated, because one analyst's superseded LADDER is three rows
 *     and naming them three times would overstate the disagreement
 *   - a row with no author is skipped, not rendered as a blank name
 *   - a departed author becomes `authorNameOf`'s prose sentinel, never an id
 */
export function otherAuthorsOf(
  superseded: readonly ValuationCaseRow[] | null | undefined,
  coveringUserId?: string | null,
): string[] {
  const seen = new Set<string>()
  for (const row of superseded ?? []) {
    const uid = (row as { user_id?: string | null }).user_id
    if (!uid || uid === coveringUserId) continue
    seen.add(authorNameOf(row))
  }
  return [...seen]
}

export function selectPublishedTarget(
  rows: readonly OfficialTargetRow[] | null | undefined,
  opts?: { coveringUserId?: string | null },
): PublishedTarget {
  const resolved = resolveValuationCases(rows as readonly ValuationCaseRow[], opts)
  const cases = resolved.cases as OfficialTargetRow[]
  const superseded = resolved.superseded as OfficialTargetRow[]

  if (cases.length === 0) {
    return {
      value: null,
      basis: null,
      freshnessRow: null,
      cases: [],
      superseded,
      authority: resolved.authority,
      authorCount: resolved.authorCount,
      conflictingOfficialScenarioIds: resolved.conflictingOfficialScenarioIds,
    }
  }

  const shared = {
    cases,
    superseded,
    authority: resolved.authority,
    authorCount: resolved.authorCount,
    conflictingOfficialScenarioIds: resolved.conflictingOfficialScenarioIds,
  }

  if (cases.length === 1) {
    return {
      ...shared,
      value: Number(cases[0].price),
      basis: {
        kind: 'single',
        caseCount: 1,
        caseName: cases[0].scenarios?.name ?? null,
        authorCount: 1,
      },
      freshnessRow: cases[0],
    }
  }

  const weighted = weightedScenarioValue(
    cases.map((r) => ({ price: r.price, probability: r.probability })),
    null,
  )

  if (weighted.value != null) {
    return {
      ...shared,
      value: weighted.value,
      basis: {
        kind: 'probability_weighted',
        caseCount: cases.length,
        authorCount: 1,
      },
      freshnessRow: null,
    }
  }

  /* Several cases from ONE author and still no usable set of weights -- the
     analyst left a probability off, or their own weights do not sum. Showing
     one is the only option left; naming it is what keeps that from reading as
     a considered view. Sorted so the case shown does not depend on the order
     PostgREST returned the rows in. */
  const shown = [...cases].sort((a, b) =>
    Number(b.price) - Number(a.price)
    || String(a.id ?? '').localeCompare(String(b.id ?? '')),
  )[0]

  return {
    ...shared,
    value: Number(shown.price),
    basis: {
      kind: 'one_of_many',
      caseCount: cases.length,
      caseName: shown.scenarios?.name ?? null,
      authorCount: 1,
    },
    freshnessRow: shown,
  }
}
