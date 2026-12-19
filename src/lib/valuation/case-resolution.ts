/**
 * WHOSE cases a valuation number stands for, and what authority it carries.
 *
 * This is the case-resolution half of the valuation contract. The other half
 * -- the arithmetic -- is `weighted-scenarios.ts`. They are separate because
 * they fail differently: the arithmetic fails by producing a wrong number, and
 * resolution fails by producing a number that is right about the wrong rows.
 *
 * ── Why this module exists ────────────────────────────────────────────────
 *
 * The asset header and ACT AI were both reading `analyst_price_targets` and
 * both computing a probability-weighted value with the SAME arithmetic, and
 * they still disagreed about $AMZN:
 *
 *   header:  "$278 · +10.9% · weighted across 3 cases"
 *   ACT AI:  "The firm has no probability-weighted value on $AMZN right now,
 *             because the official cases carry 125% of weight in total."
 *
 * Neither was doing the sum wrong. They disagreed about which rows were the
 * cases. Sharing the arithmetic was never going to fix that, because the
 * arithmetic was never the part that differed.
 *
 * ── Why a ladder has more rows than it has cases ──────────────────────────
 *
 * `is_official` is set by a trigger from `is_covering_analyst(asset_id,
 * user_id)` and is NEVER cleared when coverage moves. A previous coverer's row
 * therefore stays official indefinitely. Measured on staging, Brightwater:
 *
 *   AMZN   Mitchell [covers] Base 285@55, Bear 195@20, Bull 330@25  = 100%
 *          Thompson [STALE]  Bear 195@25                            → 125%
 *   GOOGL  Mitchell [covers] Base 285@55, Bear 190@20, Bull 340@25  = 100%
 *          Thompson [STALE]  Base 185@55                            → 155%
 *   NVDA   Mitchell [covers] Base 150@55, Bear  85@20, Bull 240@25  = 100%
 *
 * Twenty of the 22 assets with official targets have one author and sum to
 * 100. AMZN and GOOGL are the whole of the problem, and both are one stale
 * author.
 *
 * ── The rule: resolve an AUTHOR, then take that author's whole set ────────
 *
 * Collapsing per scenario and weighting whatever survives is not enough. It
 * happens to give the right answer on this data -- Mitchell's rows are newer,
 * so they win every scenario -- but nothing guarantees it. Two analysts whose
 * rows interleave by date would yield a ladder with one person's Bull and
 * another's Bear, summing to 100, published as a single number. That is
 * blending probabilities across analysts, which is never valid: a probability
 * is a statement about ONE person's distribution, and two people's weights do
 * not compose into a third person's view.
 *
 * So resolution picks one author and takes their complete set. Rows belonging
 * to anyone else are not dropped and not hidden -- they are returned as
 * `superseded`, with their attribution, so a caller can surface a conflicting
 * perspective instead of pretending it does not exist.
 *
 * ── On "firm target" ──────────────────────────────────────────────────────
 *
 * `CaseAuthority` has a `firm_established` member and NOTHING IN THIS
 * REPOSITORY CAN RETURN IT. That is deliberate and it is the honest state of
 * the schema: `analyst_price_targets` has no column that expresses firm-level
 * authority. Its columns are id, asset_id, scenario_id, user_id, price,
 * timeframe, reasoning, probability, is_official, the draft_* mirror, dates
 * and organization_id. `is_official` means "the covering analyst wrote this",
 * which is a statement about provenance, not endorsement.
 *
 * The member exists so that the day an approval path is built, the surfaces
 * have a name to switch on rather than a boolean to re-interpret -- and so
 * that a reader of this file learns the authority is absent rather than
 * assuming `is_official` supplies it. Until then, no surface may print the
 * words "firm target", and `assertNeverFirmEstablished` below is the gate.
 */

import { supersedes, type TargetRow } from '../signals/current-ladder'

/**
 * How much weight a resolved set of cases is entitled to carry.
 *
 *   firm_established    The firm has explicitly adopted these as its target.
 *                       UNREACHABLE: no column expresses this. See the header.
 *
 *   current_coverage    The complete scenario set of the analyst who currently
 *                       covers the asset. Presentable as the current coverage
 *                       case. NOT presentable as the firm's target.
 *
 *   individual_analyst  One analyst's set, where that analyst is not known to
 *                       be the current coverer -- either because nobody covers
 *                       the asset, or because the caller did not supply
 *                       coverage and precedence had to resolve the author.
 */
export type CaseAuthority = 'firm_established' | 'current_coverage' | 'individual_analyst'

/** One row of `analyst_price_targets`, as every valuation read selects it. */
export interface ValuationCaseRow {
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

export interface ResolvedCases {
  authority: CaseAuthority
  /** The author whose set `cases` is, or null when there are no cases. */
  authorId: string | null
  /** That author's current case per scenario. Never mixes authors. */
  cases: ValuationCaseRow[]
  /**
   * Everything official and priced that is NOT in `cases`: another analyst's
   * perspective, or an older version of one of this author's own cases.
   *
   * Preserved rather than discarded. A surface that shows a weighted number
   * while a different analyst is on the record with a conflicting case owes
   * the reader that fact, and deleting the row to make the arithmetic tidy is
   * the one thing that must not happen.
   */
  superseded: ValuationCaseRow[]
  /** Distinct authors among `superseded`, so a caller can say how many. */
  otherAuthorIds: string[]
  /** Distinct authors across every official priced row, `cases` included. */
  authorCount: number
  /**
   * Scenarios on which MORE THAN ONE analyst is marked official.
   *
   * Distinct from `otherAuthorIds`, and the distinction is the point.
   * `otherAuthorIds` says a colleague also has a view -- normal, healthy, and
   * already surfaced as "Also on record". This says the DATA IS CONTRADICTORY
   * about who the official holder of that scenario is: two people are both
   * flagged as the official Bull, and precedence silently picked one.
   *
   * Measured on production 2026-12-16: 7 scenarios across 4 assets.
   *
   * The cause is upstream of this module and cannot be fixed inside it:
   * `is_official` is set by a trigger from `is_covering_analyst` and is NEVER
   * cleared when coverage moves, so a previous coverer's row stays official
   * indefinitely. Deciding what to do with that row is a product question
   * about the record (backlog J.2). Telling the reader a contradiction exists
   * is not, and is what this field is for.
   *
   * Scenario ids, not names -- the caller holds the names. Sorted, so the
   * value is stable under row reordering like the rest of this contract.
   */
  conflictingOfficialScenarioIds: string[]
}

const priced = (r: ValuationCaseRow | null | undefined): boolean =>
  Number.isFinite(Number(r?.price)) && Number(r?.price) > 0

const authorOf = (r: ValuationCaseRow): string => String(r.user_id ?? '')

/**
 * A stable key for a case.
 *
 * Falls back to the row's POSITION, not its id: a caller may pass a literal
 * with no id, and `row:undefined` would be the same key for every such row,
 * collapsing a whole ladder into its first rung. A row with no scenario cannot
 * be a newer version OF anything, so it stands alone either way.
 */
const caseKey = (r: ValuationCaseRow, i: number): string =>
  r.scenario_id ?? `row:${String(r.id ?? `@${i}`)}`

/**
 * Resolve which cases a valuation number may be computed from.
 *
 * Pure and order-independent: shuffling `rows` cannot change the result, which
 * the suite asserts over a permutation of the real AMZN ladder.
 *
 * `coveringUserId` is the analyst the `coverage` table says currently covers
 * the asset. Supply it where it is known -- it is the only input that can
 * distinguish `current_coverage` from `individual_analyst`. Where it is absent
 * or holds no official priced row, the author is resolved by the same
 * precedence `selectCurrentLadders` uses, and the authority is reported as
 * `individual_analyst` rather than guessed upward.
 */
export function resolveValuationCases(
  rows: readonly ValuationCaseRow[] | null | undefined,
  opts?: { coveringUserId?: string | null },
): ResolvedCases {
  const official = (rows || []).filter((r) => r?.is_official === true && priced(r))

  if (official.length === 0) {
    return {
      authority: 'individual_analyst',
      authorId: null,
      cases: [],
      superseded: [],
      otherAuthorIds: [],
      authorCount: 0,
      conflictingOfficialScenarioIds: [],
    }
  }

  const authorCount = new Set(official.map(authorOf)).size

  /*
   * Pick the author.
   *
   * The covering analyst wins outright when they hold any official priced row.
   * Otherwise the author of the most-superseding row takes it -- which is the
   * author whose work is most current, and the same ordering the ladder uses,
   * so the two cannot disagree about whose framework is live.
   */
  const covering = String(opts?.coveringUserId ?? '')
  const coveringHoldsRows = covering !== '' && official.some((r) => authorOf(r) === covering)

  let authorId: string
  let authority: CaseAuthority
  if (coveringHoldsRows) {
    authorId = covering
    authority = 'current_coverage'
  } else {
    const leader = official.reduce((best, r) =>
      supersedes(r as TargetRow, best as TargetRow) ? r : best)
    authorId = authorOf(leader)
    authority = 'individual_analyst'
  }

  const mine = official.filter((r) => authorOf(r) === authorId)
  const theirs = official.filter((r) => authorOf(r) !== authorId)

  /* One row per scenario within the chosen author's own rows. An analyst can
     hold two versions of their own Base case; the newer one is the case. */
  const winners = new Map<string, ValuationCaseRow>()
  mine.forEach((r, i) => {
    const key = caseKey(r, i)
    const held = winners.get(key)
    if (!held || supersedes(r as TargetRow, held as TargetRow)) winners.set(key, r)
  })
  const cases = [...winners.values()]
  const selfSuperseded = mine.filter((r) => !cases.includes(r))

  const superseded = [...selfSuperseded, ...theirs]

  /*
   * Which scenarios carry more than one official ANALYST.
   *
   * Computed over `official` -- every official priced row, not just the
   * chosen author's -- because the conflict is precisely between the chosen
   * author and somebody else. Rows with no scenario are skipped: a row that
   * names no scenario cannot contradict another row about one.
   *
   * Note this counts distinct AUTHORS per scenario, not rows. One analyst
   * holding two official versions of their own Base case is a supersession,
   * which `cases` already resolves by recency, and is not a conflict.
   */
  const officialAuthorsByScenario = new Map<string, Set<string>>()
  for (const r of official) {
    if (r.scenario_id == null) continue
    const key = String(r.scenario_id)
    const set = officialAuthorsByScenario.get(key) ?? new Set<string>()
    set.add(authorOf(r))
    officialAuthorsByScenario.set(key, set)
  }
  const conflictingOfficialScenarioIds = [...officialAuthorsByScenario.entries()]
    .filter(([, authors]) => authors.size > 1)
    .map(([scenarioId]) => scenarioId)
    .sort()

  return {
    authority,
    authorId,
    cases,
    superseded,
    otherAuthorIds: [...new Set(theirs.map(authorOf))].sort(),
    authorCount,
    conflictingOfficialScenarioIds,
  }
}

/**
 * The gate on the words "firm target".
 *
 * Call it with any authority a surface is about to label. It throws if that
 * authority is `firm_established`, because nothing can produce one yet and a
 * surface reaching this branch means somebody has wired a new column through
 * without deciding what the label should say.
 *
 * A type-level `never` check would be compile-time only, and this repository
 * ships with 8,021 known type errors -- a new one would not be noticed. This
 * fails at runtime, in a test, by name.
 */
export function assertFirmAuthorityIsUnreachable(authority: CaseAuthority): void {
  if (authority === 'firm_established') {
    throw new Error(
      'firm_established authority is not expressible in this schema: ' +
      'analyst_price_targets has no firm-level approval column, and is_official ' +
      'only records that the covering analyst wrote the row. If an approval ' +
      'path now exists, decide what the label says before switching on this.',
    )
  }
}

/**
 * A case author's display name, or an explicit statement that it is unreadable.
 *
 * NEVER returns an empty string or a bare null that reads as "no author". A
 * case always has one; what varies is whether this caller may READ their
 * profile. `public.users` is readable under "Users can read users in current
 * org", which requires an ACTIVE membership -- and a superseded case belongs
 * by definition to a PREVIOUS coverer, who may have left. The embed then
 * returns null with no error, so a caller that treats null as "unattributed"
 * would quietly drop the attribution it was asked to preserve.
 *
 * The sentinel is prose because it goes to a language model, which must be
 * able to say WHY it cannot name someone rather than omitting them.
 */
export const UNREADABLE_AUTHOR = "name not readable (no longer an active member of this organization)";

export function authorNameOf(row: unknown): string {
  const u = (row as { users?: { first_name?: string | null; last_name?: string | null; email?: string | null } } | null | undefined)?.users;
  if (!u) return UNREADABLE_AUTHOR;
  const full = [u.first_name, u.last_name].filter((x) => !!x && String(x).trim() !== "").join(" ").trim();
  if (full !== "") return full;
  // An email is a weaker attribution than a name and a far better one than a
  // UUID, so it is the fallback rather than a failure.
  const email = (u.email ?? "").trim();
  return email !== "" ? email : UNREADABLE_AUTHOR;
}
